//! Global palette quantization: NeuQuant (`color_quant`, MIT) with a reserved transparent
//! index 0, and a position-only ordered (Bayer 8×8) dither so frame deltas stay stable.

use crate::settings::Dither;
use color_quant::NeuQuant;
use image::RgbaImage;
use rayon::prelude::*;
use std::collections::{HashMap, HashSet};

pub type Palette = Vec<[u8; 4]>;

/// Largest step between neighbours that still counts as a smooth gradient.
const SMOOTH_STEP: u8 = 6;

const BAYER8: [[u8; 8]; 8] = [
    [0, 32, 8, 40, 2, 34, 10, 42],
    [48, 16, 56, 24, 50, 18, 58, 26],
    [12, 44, 4, 36, 14, 46, 6, 38],
    [60, 28, 52, 20, 62, 30, 54, 22],
    [3, 35, 11, 43, 1, 33, 9, 41],
    [51, 19, 59, 27, 49, 17, 57, 25],
    [15, 47, 7, 39, 13, 45, 5, 37],
    [63, 31, 55, 23, 61, 29, 53, 21],
];

/// If all frames together use at most `limit` distinct colours (transparent counted once),
/// return that exact palette with transparent at index 0. This makes palette mode lossless.
pub fn exact_palette(frames: &[RgbaImage], limit: usize) -> Option<Palette> {
    let mut set: HashSet<[u8; 4]> = HashSet::new();
    set.insert([0, 0, 0, 0]);
    for f in frames {
        for p in f.pixels() {
            let c = if p.0[3] == 0 { [0, 0, 0, 0] } else { p.0 };
            if set.insert(c) && set.len() > limit {
                return None;
            }
        }
    }
    let mut pal: Palette = set.into_iter().filter(|c| *c != [0, 0, 0, 0]).collect();
    pal.sort_unstable();
    pal.insert(0, [0, 0, 0, 0]);
    Some(pal)
}

/// Train NeuQuant on a subsample of every frame's visible pixels.
pub fn build_palette(frames: &[RgbaImage], colors: usize, effort: u8) -> Palette {
    let colors = colors.clamp(2, 256);
    let total: usize = frames.iter().map(|f| (f.width() * f.height()) as usize).sum();
    let budget = 1_500_000usize;
    let step = (total / budget).max(1);
    let mut sample = Vec::with_capacity((total / step + 1) * 4);
    let mut i = 0usize;
    for f in frames {
        for p in f.pixels() {
            if i.is_multiple_of(step) && p.0[3] > 0 {
                sample.extend_from_slice(&p.0);
            }
            i += 1;
        }
    }
    let mut pal: Palette = vec![[0, 0, 0, 0]];
    if sample.is_empty() {
        return pal;
    }
    let samplefac = match effort {
        1 => 10,
        2 => 3,
        _ => 1,
    };
    let nq = NeuQuant::new(samplefac, colors - 1, &sample);
    let map = nq.color_map_rgba();
    let mut seen = HashSet::new();
    seen.insert([0u8, 0, 0, 0]);
    for c in map.as_chunks::<4>().0 {
        let c = *c;
        if c[3] > 0 && seen.insert(c) {
            pal.push(c);
        }
    }
    refine(&mut pal, &sample, 2 + 2 * effort.min(3) as usize);
    snap_dominant(&mut pal, &sample);
    pal
}

/// A few k-means rounds: every entry moves to the average of the colours it stands for. Sharper than NeuQuant
/// alone at the same number of colours. Near-identical colours are counted together to keep this quick.
fn refine(pal: &mut Palette, sample: &[u8], rounds: usize) {
    let mut bins: HashMap<[u8; 4], [u64; 5]> = HashMap::new();
    for c in sample.as_chunks::<4>().0 {
        let s = bins.entry([c[0] >> 2, c[1] >> 2, c[2] >> 2, c[3] >> 3]).or_default();
        for k in 0..4 {
            s[k] += c[k] as u64;
        }
        s[4] += 1;
    }
    let mean = |s: &[u64; 5]| -> [u8; 4] { std::array::from_fn(|k| ((s[k] + s[4] / 2) / s[4]) as u8) };
    let bins: Vec<[u64; 5]> = bins.into_values().collect();
    for _ in 0..rounds {
        let near: Vec<u8> = bins.par_iter().map(|s| nearest(pal, mean(s).map(|v| v as i32))).collect();
        let mut sum = vec![[0u64; 5]; pal.len()];
        for (s, i) in bins.iter().zip(&near) {
            for k in 0..5 {
                sum[*i as usize][k] += s[k];
            }
        }
        for (p, s) in pal.iter_mut().zip(&sum).skip(1) {
            if s[4] > 0 {
                *p = mean(s);
            }
        }
    }
}

/// NeuQuant drifts large flat areas (backgrounds, flattened colours) by several levels, which is
/// very visible. Snap the nearest entry of each dominant colour (≥ 0.5 % of pixels) to the exact
/// colour, at most one dominant colour per entry.
fn snap_dominant(pal: &mut Palette, sample: &[u8]) {
    let mut counts: HashMap<[u8; 4], u32> = HashMap::new();
    for c in sample.as_chunks::<4>().0 {
        *counts.entry(*c).or_insert(0) += 1;
    }
    let min = (sample.len() / 4 / 200).max(1) as u32;
    let mut dom: Vec<([u8; 4], u32)> = counts.into_iter().filter(|(_, n)| *n >= min).collect();
    dom.sort_unstable_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
    let mut taken = HashSet::new();
    for (c, _) in dom {
        if let Some(i) = pal.iter().position(|p| *p == c) {
            taken.insert(i);
            continue;
        }
        let key = [c[0] as i32, c[1] as i32, c[2] as i32, c[3] as i32];
        let mut best = (u32::MAX, 0usize);
        for (i, p) in pal.iter().enumerate().skip(1) {
            if taken.contains(&i) {
                continue;
            }
            let d = dist(p, key);
            if d < best.0 {
                best = (d, i);
            }
        }
        if best.1 == 0 {
            break;
        }
        pal[best.1] = c;
        taken.insert(best.1);
    }
}

/// How different two colours look: green counts most, and colour counts less the more see-through `c` is, so
/// the palette is not spent on tints nobody can see in soft shadows and glows.
#[inline]
fn dist(p: &[u8; 4], c: [i32; 4]) -> u32 {
    let d = |k: usize| {
        let v = p[k] as i32 - c[k];
        (v * v) as u32
    };
    let visible = 64 + c[3] as u32 * 192 / 255;
    (d(0) * 2 + d(1) * 4 + d(2)) * visible / 256 + d(3) * 3
}

/// Nearest palette entry (index ≥ 1).
fn nearest(pal: &Palette, c: [i32; 4]) -> u8 {
    let mut best = (u32::MAX, 1u8);
    for (i, p) in pal.iter().enumerate().skip(1) {
        let d = dist(p, c);
        if d < best.0 {
            best = (d, i as u8);
            if d == 0 {
                break;
            }
        }
    }
    best.1
}

/// Whether the picture changes only gently around (x, y). Grain there hides banding; on lines and texture it
/// would only blur them and make the file bigger.
fn is_smooth(f: &RgbaImage, x: u32, y: u32) -> bool {
    let c = f.get_pixel(x, y).0;
    [(-1i64, 0i64), (1, 0), (0, -1), (0, 1)].iter().all(|(dx, dy)| {
        let (nx, ny) = (x as i64 + dx, y as i64 + dy);
        if nx < 0 || ny < 0 || nx >= f.width() as i64 || ny >= f.height() as i64 {
            return true;
        }
        let n = f.get_pixel(nx as u32, ny as u32).0;
        (0..4).all(|k| n[k].abs_diff(c[k]) <= SMOOTH_STEP)
    })
}

/// Map frames onto `pal`, returning RGBA frames whose pixels are palette colours exactly.
pub fn remap(frames: &[RgbaImage], pal: &Palette, dither: Dither) -> Vec<RgbaImage> {
    let n = pal.len().max(2) as f32;
    let spread = if dither == Dither::Ordered { (24.0 / n.cbrt()).clamp(2.0, 8.0) } else { 0.0 };
    let exact: HashSet<[u8; 4]> = pal.iter().skip(1).copied().collect();
    frames
        .par_iter()
        .map(|f| {
            let mut cache: HashMap<[i32; 4], u8> = HashMap::new();
            let mut out = RgbaImage::new(f.width(), f.height());
            for (x, y, p) in f.enumerate_pixels() {
                let [r, g, b, a] = p.0;
                if a == 0 || pal.len() < 2 {
                    out.put_pixel(x, y, image::Rgba([0, 0, 0, 0]));
                    continue;
                }
                let o = if spread > 0.0 {
                    ((BAYER8[(y & 7) as usize][(x & 7) as usize] as f32 + 0.5) / 64.0 - 0.5) * spread
                } else {
                    0.0
                };
                // colours the palette holds exactly are never dithered: flat areas stay flat
                let o = if spread == 0.0 || exact.contains(&p.0) || !is_smooth(f, x, y) { 0 } else { o.round() as i32 };
                let key = [
                    (r as i32 + o).clamp(0, 255),
                    (g as i32 + o).clamp(0, 255),
                    (b as i32 + o).clamp(0, 255),
                    a as i32,
                ];
                let idx = *cache.entry(key).or_insert_with(|| nearest(pal, key));
                out.put_pixel(x, y, image::Rgba(pal[idx as usize]));
            }
            out
        })
        .collect()
}

/// Fewer than one distinct colour per eight pixels.
pub fn is_flat_art(img: &RgbaImage) -> bool {
    let limit = (img.width() as usize * img.height() as usize) / 8;
    let mut seen = HashSet::new();
    img.pixels().all(|p| !seen.insert(p.0) || seen.len() <= limit)
}

/// Of several encodings of the same picture, the best trade between looks and size: a sharper one may cost up to
/// half as much again as the smallest. `(bytes, psnr in dB)` each; returns the index.
pub fn best_trade(candidates: &[(usize, f64)]) -> usize {
    // Measured on lossy WebP: one dB more costs about a fifth of a doubling in size.
    let cost = |c: &(usize, f64)| (c.0.max(1) as f64).log2() - 0.2 * c.1.min(48.0);
    let limit = candidates.iter().map(|c| c.0).min().unwrap_or(0) * 3 / 2;
    (0..candidates.len())
        .filter(|&i| candidates[i].0 <= limit)
        .min_by(|&a, &b| cost(&candidates[a]).total_cmp(&cost(&candidates[b])))
        .unwrap_or(0)
}

/// Peak signal-to-noise ratio over RGBA (alpha-weighted colour + alpha), in dB.
pub fn psnr(a: &RgbaImage, b: &RgbaImage) -> f64 {
    assert_eq!(a.dimensions(), b.dimensions());
    let mut se = 0f64;
    let mut n = 0f64;
    for (p, q) in a.pixels().zip(b.pixels()) {
        let (pa, qa) = (p.0[3] as f64 / 255.0, q.0[3] as f64 / 255.0);
        for c in 0..3 {
            let d = p.0[c] as f64 * pa - q.0[c] as f64 * qa;
            se += d * d;
        }
        let d = p.0[3] as f64 - q.0[3] as f64;
        se += d * d;
        n += 4.0;
    }
    if se == 0.0 {
        return f64::INFINITY;
    }
    10.0 * (255.0f64 * 255.0 / (se / n)).log10()
}
