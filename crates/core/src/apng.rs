//! Hand-written APNG muxer.
//!
//! * Frame 0 is the default image (fcTL before IDAT), later frames use fdAT.
//! * The encoder tracks the exact decoder canvas, including each frame's dispose op
//!   (NONE / BACKGROUND / PREVIOUS, chosen greedily per frame for the cheapest next frame).
//!   The "unchanged pixel" test compares each new frame against that
//!   reconstruction (never against the previous *source* frame), so lossy error cannot drift.
//! * Changed-rectangle cropping, per-frame choice of `blend_op` OVER vs SOURCE (smaller wins),
//!   identical frames merged into the previous frame's delay.
//! * Palette (1/2/4/8-bit packed, tRNS) or true-colour (RGB or RGBA) output. Opaque RGB output
//!   gets an unused tRNS colour key so OVER frames can mark unchanged pixels as transparent.
//! * Per-row adaptive filtering (min-sum-of-abs) vs filter-none, whichever deflates smaller.
//! * Effort 3 uses Zopfli with an iteration count capped by total raw bytes; the Zopfli result is
//!   only kept if it is not larger than the zlib-9 result.

use crate::{quant::Palette, Cancel};
use image::RgbaImage;
use rayon::prelude::*;
use std::collections::HashMap;
use std::io::Write;
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Blend {
    Source,
    Over,
}

pub struct ApngParams<'a> {
    pub frames: &'a [RgbaImage],
    /// Duration of each frame in source ticks (1 tick = 1/fps s).
    pub durations: &'a [u32],
    pub fps: f32,
    pub loops: u32,
    /// `Some` = indexed output; every pixel of every frame must be a palette colour.
    pub palette: Option<&'a Palette>,
    /// Per-channel tolerance for the unchanged-pixel test (0 = exact).
    pub tolerance: u8,
    pub delta: bool,
    pub effort: u8,
    /// Override the Zopfli iteration count (used when many stills share one time budget).
    pub zopfli_iters: Option<u64>,
    /// Stop starting new Zopfli runs after this instant (zlib-9 result is kept instead).
    pub deadline: Option<Instant>,
    /// Once cancelled, the remaining frames are skipped. The result is then useless: check before using it.
    pub cancel: &'a Cancel,
}

/// Wall-clock budget for the Zopfli stage of one encode.
pub const ZOPFLI_BUDGET: Duration = Duration::from_secs(8);

#[derive(Debug, Clone, Default)]
pub struct ApngStats {
    pub frames_written: usize,
    pub over_frames: usize,
    pub zopfli_iterations: u64,
}

struct Plan {
    x: u32,
    y: u32,
    w: u32,
    h: u32,
    start: u32,
    dur: u32,
    dispose: Dispose,
    source: Vec<[u8; 4]>,
    over: Option<Vec<[u8; 4]>>,
}

#[derive(Clone, Copy)]
struct Fmt {
    color_type: u8,
    bit_depth: u8,
    channels: usize, // bytes per pixel when bit_depth == 8
    /// RGB colour key written as tRNS: lets opaque true-colour frames use blend OVER.
    key: Option<[u8; 3]>,
}

/// Find an RGB colour that no frame uses (a 2^24-bit set, 2 MiB), for the tRNS colour key.
fn unused_color(frames: &[RgbaImage]) -> Option<[u8; 3]> {
    let mut used = vec![0u64; (1 << 24) / 64];
    for f in frames {
        for p in f.pixels() {
            let v = (p.0[0] as usize) << 16 | (p.0[1] as usize) << 8 | p.0[2] as usize;
            used[v / 64] |= 1 << (v % 64);
        }
    }
    // Prefer a colour far from typical content; any free one works.
    let start = 0xFF00FF / 64;
    (start..used.len()).chain(0..start).find(|&i| used[i] != u64::MAX).map(|i| {
        let v = i * 64 + (!used[i]).trailing_zeros() as usize;
        [(v >> 16) as u8, (v >> 8) as u8, v as u8]
    })
}

pub fn encode(p: &ApngParams) -> (Vec<u8>, ApngStats) {
    assert!(!p.frames.is_empty());
    assert_eq!(p.frames.len(), p.durations.len());
    let (w, h) = p.frames[0].dimensions();

    let has_alpha = p.palette.is_some() || p.frames.iter().any(|f| f.pixels().any(|px| px.0[3] < 255));
    let fmt = match p.palette {
        Some(pal) => {
            let n = pal.len();
            let bd = if n <= 2 {
                1
            } else if n <= 4 {
                2
            } else if n <= 16 {
                4
            } else {
                8
            };
            Fmt { color_type: 3, bit_depth: bd, channels: 1, key: None }
        }
        None if has_alpha => Fmt { color_type: 6, bit_depth: 8, channels: 4, key: None },
        None => {
            let key = if p.delta && p.frames.len() > 1 { unused_color(p.frames) } else { None };
            Fmt { color_type: 2, bit_depth: 8, channels: 3, key }
        }
    };

    let plans = plan_frames(p, w, h, has_alpha || fmt.key.is_some());
    let index: HashMap<[u8; 4], u8> =
        p.palette.map(|pal| pal.iter().enumerate().rev().map(|(i, c)| (*c, i as u8)).collect()).unwrap_or_default();

    let raw_total: usize = plans.iter().map(|pl| (pl.w * pl.h) as usize * fmt.channels).sum();
    let zopfli_iters = if p.effort >= 3 { p.zopfli_iters.unwrap_or_else(|| zopfli_iterations(raw_total)) } else { 0 };
    let deadline = p.deadline.unwrap_or_else(|| Instant::now() + ZOPFLI_BUDGET);

    // Compress every frame in parallel; pick blend op and filter strategy per frame.
    let compressed: Vec<(Vec<u8>, Blend)> = plans
        .par_iter()
        .map(|pl| {
            if p.cancel.is_cancelled() {
                return (Vec::new(), Blend::Source);
            }
            let mut best: Option<(Vec<u8>, Blend, Vec<u8>)> = None;
            let mut cands = vec![(Blend::Source, &pl.source)];
            if let Some(o) = &pl.over {
                cands.push((Blend::Over, o));
            }
            for (blend, px) in cands {
                for raw in filtered_variants(px, pl.w, pl.h, fmt, &index, p.effort) {
                    let z = zlib(&raw, if p.effort == 1 { 6 } else { 9 });
                    if best.as_ref().is_none_or(|b| z.len() < b.0.len()) {
                        best = Some((z, blend, raw));
                    }
                }
            }
            let (mut z, blend, raw) = best.expect("at least one candidate");
            if zopfli_iters > 0 && Instant::now() < deadline && !p.cancel.is_cancelled() {
                let zz = zopfli_zlib(&raw, zopfli_iters);
                if zz.len() <= z.len() {
                    z = zz;
                }
            }
            (z, blend)
        })
        .collect();

    // Mux.
    let mut out = Vec::with_capacity(compressed.iter().map(|c| c.0.len() + 64).sum::<usize>() + 1024);
    out.extend_from_slice(b"\x89PNG\r\n\x1a\n");
    let mut ihdr = Vec::with_capacity(13);
    ihdr.extend_from_slice(&w.to_be_bytes());
    ihdr.extend_from_slice(&h.to_be_bytes());
    ihdr.extend_from_slice(&[fmt.bit_depth, fmt.color_type, 0, 0, 0]);
    chunk(&mut out, b"IHDR", &ihdr);
    let mut actl = Vec::with_capacity(8);
    actl.extend_from_slice(&(plans.len() as u32).to_be_bytes());
    actl.extend_from_slice(&p.loops.to_be_bytes());
    chunk(&mut out, b"acTL", &actl);
    if let Some(pal) = p.palette {
        let plte: Vec<u8> = pal.iter().flat_map(|c| [c[0], c[1], c[2]]).collect();
        chunk(&mut out, b"PLTE", &plte);
        let last = pal.iter().rposition(|c| c[3] < 255);
        if let Some(last) = last {
            let trns: Vec<u8> = pal[..=last].iter().map(|c| c[3]).collect();
            chunk(&mut out, b"tRNS", &trns);
        }
    }
    if let Some(k) = fmt.key {
        let trns: Vec<u8> = k.iter().flat_map(|c| [0, *c]).collect();
        chunk(&mut out, b"tRNS", &trns);
    }

    let mut seq: u32 = 0;
    let mut stats = ApngStats { frames_written: plans.len(), zopfli_iterations: zopfli_iters, ..Default::default() };
    for (i, (pl, (data, blend))) in plans.iter().zip(compressed.iter()).enumerate() {
        let (num, den) = delay(pl.start, pl.dur, p.fps);
        let mut fctl = Vec::with_capacity(26);
        for v in [seq, pl.w, pl.h, pl.x, pl.y] {
            fctl.extend_from_slice(&v.to_be_bytes());
        }
        fctl.extend_from_slice(&num.to_be_bytes());
        fctl.extend_from_slice(&den.to_be_bytes());
        fctl.push(pl.dispose as u8);
        fctl.push(if *blend == Blend::Over { 1 } else { 0 });
        if *blend == Blend::Over {
            stats.over_frames += 1;
        }
        chunk(&mut out, b"fcTL", &fctl);
        seq += 1;
        if i == 0 {
            chunk(&mut out, b"IDAT", data);
        } else {
            let mut fd = Vec::with_capacity(data.len() + 4);
            fd.extend_from_slice(&seq.to_be_bytes());
            fd.extend_from_slice(data);
            chunk(&mut out, b"fdAT", &fd);
            seq += 1;
        }
    }
    chunk(&mut out, b"IEND", &[]);
    (out, stats)
}

/// Encode a single still PNG with the same optimiser (used for Lottie image assets).
pub fn encode_still(
    img: &RgbaImage,
    palette: Option<&Palette>,
    effort: u8,
    zopfli_iters: Option<u64>,
    deadline: Option<Instant>,
    cancel: &Cancel,
) -> Vec<u8> {
    let frames = std::slice::from_ref(img);
    let (apng, _) = encode(&ApngParams {
        frames,
        durations: &[1],
        fps: 1.0,
        loops: 0,
        palette,
        tolerance: 0,
        delta: false,
        effort,
        zopfli_iters,
        deadline,
        cancel,
    });
    strip_animation(&apng)
}

/// Remove acTL/fcTL chunks so a 1-frame APNG becomes a plain PNG.
fn strip_animation(png: &[u8]) -> Vec<u8> {
    let mut out = png[..8].to_vec();
    let mut i = 8;
    while i + 12 <= png.len() {
        let len = u32::from_be_bytes(png[i..i + 4].try_into().unwrap()) as usize;
        let ty = &png[i + 4..i + 8];
        let end = i + 12 + len;
        if ty != b"acTL" && ty != b"fcTL" {
            out.extend_from_slice(&png[i..end]);
        }
        i = end;
    }
    out
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
enum Dispose {
    None = 0,
    Background = 1,
    Previous = 2,
}

type Rect = (u32, u32, u32, u32);

/// Bounding box (x0, y0, x1, y1) and count of pixels that differ by more than `tol`.
fn diff_box(a: &RgbaImage, b: &RgbaImage, tol: i16) -> Option<(Rect, usize)> {
    let (w, h) = a.dimensions();
    let (mut x0, mut y0, mut x1, mut y1, mut n) = (u32::MAX, u32::MAX, 0u32, 0u32, 0usize);
    for y in 0..h {
        for x in 0..w {
            if changed(a.get_pixel(x, y).0, b.get_pixel(x, y).0, tol) {
                x0 = x0.min(x);
                y0 = y0.min(y);
                x1 = x1.max(x);
                y1 = y1.max(y);
                n += 1;
            }
        }
    }
    (n > 0).then_some(((x0, y0, x1, y1), n))
}

#[inline]
fn changed(a: [u8; 4], b: [u8; 4], tol: i16) -> bool {
    if a[3] == 0 && b[3] == 0 {
        return false;
    }
    (0..4).any(|c| (a[c] as i16 - b[c] as i16).abs() > tol)
}

/// Plan every frame against the exact decoder canvas. For each frame the previous frame's
/// dispose op (NONE / BACKGROUND / PREVIOUS) is chosen so the new changed rectangle is smallest,
/// the same greedy strategy as apngopt/apngasm.
fn plan_frames(p: &ApngParams, w: u32, h: u32, can_over: bool) -> Vec<Plan> {
    let tol = p.tolerance as i16;
    let first = &p.frames[0];
    // Canvas before and after the previous output frame was drawn, and that frame's rect.
    let mut before = RgbaImage::new(w, h);
    let mut after = first.clone();
    let mut prev_rect: Rect = (0, 0, w - 1, h - 1);
    let mut plans = vec![Plan {
        x: 0,
        y: 0,
        w,
        h,
        start: 0,
        dur: p.durations[0],
        dispose: Dispose::None,
        source: first.pixels().map(|px| px.0).collect(),
        over: None,
    }];
    let mut t = p.durations[0];
    for (fi, frame) in p.frames.iter().enumerate().skip(1) {
        let dur = p.durations[fi];
        let start = t;
        t += dur;
        // Candidate canvases this frame could be drawn on.
        let none_box = diff_box(&after, frame, tol);
        if none_box.is_none() {
            // Nothing visible changed: extend the previous frame.
            plans.last_mut().unwrap().dur += dur;
            continue;
        }
        let mut best: (Dispose, RgbaImage, Option<(Rect, usize)>) = (Dispose::None, after.clone(), none_box);
        if p.delta && can_over {
            // Cost ≈ changed pixels (they must be stored) + a small charge for the rectangle area
            // (unchanged pixels inside it are cheap transparent runs under blend OVER).
            let cost = |b: &Option<(Rect, usize)>| {
                b.map_or(0, |((x0, y0, x1, y1), n)| n as u64 * 8 + (x1 - x0 + 1) as u64 * (y1 - y0 + 1) as u64 / 8)
            };
            let mut bg = after.clone();
            let (rx0, ry0, rx1, ry1) = prev_rect;
            for y in ry0..=ry1 {
                for x in rx0..=rx1 {
                    bg.put_pixel(x, y, image::Rgba([0, 0, 0, 0]));
                }
            }
            let bg_box = diff_box(&bg, frame, tol);
            if cost(&bg_box) < cost(&best.2) {
                best = (Dispose::Background, bg, bg_box);
            }
            // PREVIOUS on the first frame means BACKGROUND, so only offer it from frame 1 on.
            // Decoder compatibility: image-rs (0.25) restores the wrong canvas for PREVIOUS when the
            // frame before used BACKGROUND, so that pair is never emitted.
            let prev_prev = plans.len().checked_sub(2).map(|i| plans[i].dispose);
            if plans.len() > 1 && prev_prev != Some(Dispose::Background) {
                let pv_box = diff_box(&before, frame, tol);
                if cost(&pv_box) < cost(&best.2) {
                    best = (Dispose::Previous, before.clone(), pv_box);
                }
            }
        }
        let (dispose, mut canvas, bbox) = best;
        plans.last_mut().unwrap().dispose = dispose;
        before = canvas.clone();
        let Some(((mut x0, mut y0, mut x1, mut y1), _)) = bbox else {
            // Identical to the disposed canvas: still needs a frame, use a 1×1 no-op.
            let px = canvas.get_pixel(0, 0).0;
            plans.push(Plan {
                x: 0,
                y: 0,
                w: 1,
                h: 1,
                start,
                dur,
                dispose: Dispose::None,
                source: vec![px],
                over: None,
            });
            after = canvas;
            prev_rect = (0, 0, 0, 0);
            continue;
        };
        if !p.delta {
            (x0, y0, x1, y1) = (0, 0, w - 1, h - 1);
        }
        let (rw, rh) = (x1 - x0 + 1, y1 - y0 + 1);
        let mut source = Vec::with_capacity((rw * rh) as usize);
        let mut over = Vec::with_capacity((rw * rh) as usize);
        let mut over_ok = can_over && p.delta;
        for y in y0..=y1 {
            for x in x0..=x1 {
                let old = canvas.get_pixel(x, y).0;
                let new = frame.get_pixel(x, y).0;
                if changed(old, new, tol) {
                    source.push(new);
                    over.push(new);
                    if !(new[3] == 255 || old[3] == 0) {
                        over_ok = false;
                    }
                    canvas.put_pixel(x, y, image::Rgba(new));
                } else {
                    source.push(old);
                    over.push([0, 0, 0, 0]);
                }
            }
        }
        after = canvas;
        prev_rect = (x0, y0, x1, y1);
        plans.push(Plan {
            x: x0,
            y: y0,
            w: rw,
            h: rh,
            start,
            dur,
            dispose: Dispose::None,
            source,
            over: over_ok.then_some(over),
        });
    }
    plans
}

/// Frame delay as (num, den). Integer fps: exact ticks/fps. Otherwise cumulative-rounded ms,
/// so the total duration never drifts from `frames / fps`.
pub fn delay(start: u32, dur: u32, fps: f32) -> (u16, u16) {
    if fps.fract() == 0.0 && fps >= 1.0 && dur <= u16::MAX as u32 {
        return (dur as u16, fps as u16);
    }
    let ms = |t: u32| (t as f64 * 1000.0 / fps as f64).round() as i64;
    let d = (ms(start + dur) - ms(start)).clamp(1, u16::MAX as i64);
    (d as u16, 1000)
}

fn pack_rows(px: &[[u8; 4]], w: u32, h: u32, fmt: Fmt, index: &HashMap<[u8; 4], u8>) -> Vec<Vec<u8>> {
    let w = w as usize;
    (0..h as usize)
        .map(|y| {
            let row = &px[y * w..(y + 1) * w];
            match fmt.color_type {
                6 => row.iter().flat_map(|c| *c).collect(),
                2 => {
                    let key = fmt.key.unwrap_or([0, 0, 0]);
                    row.iter().flat_map(|c| if c[3] == 0 { key } else { [c[0], c[1], c[2]] }).collect()
                }
                _ => {
                    let idx = row.iter().map(|c| if c[3] == 0 { 0 } else { *index.get(c).unwrap_or(&0) });
                    let bd = fmt.bit_depth as usize;
                    if bd == 8 {
                        idx.collect()
                    } else {
                        let per = 8 / bd;
                        let mut out = vec![0u8; w.div_ceil(per)];
                        for (i, v) in idx.enumerate() {
                            out[i / per] |= v << (8 - bd * (i % per + 1));
                        }
                        out
                    }
                }
            }
        })
        .collect()
}

fn paeth(a: u8, b: u8, c: u8) -> u8 {
    let p = a as i16 + b as i16 - c as i16;
    let (pa, pb, pc) = ((p - a as i16).abs(), (p - b as i16).abs(), (p - c as i16).abs());
    if pa <= pb && pa <= pc {
        a
    } else if pb <= pc {
        b
    } else {
        c
    }
}

fn filter_row(ft: u8, row: &[u8], prev: &[u8], bpp: usize, out: &mut Vec<u8>) {
    out.push(ft);
    for i in 0..row.len() {
        let a = if i >= bpp { row[i - bpp] } else { 0 };
        let b = prev[i];
        let c = if i >= bpp { prev[i - bpp] } else { 0 };
        let v = match ft {
            0 => row[i],
            1 => row[i].wrapping_sub(a),
            2 => row[i].wrapping_sub(b),
            3 => row[i].wrapping_sub(((a as u16 + b as u16) / 2) as u8),
            _ => row[i].wrapping_sub(paeth(a, b, c)),
        };
        out.push(v);
    }
}

/// Raw (filtered) image data variants to try: filter-none and per-row adaptive (min sum of abs).
fn filtered_variants(
    px: &[[u8; 4]],
    w: u32,
    h: u32,
    fmt: Fmt,
    index: &HashMap<[u8; 4], u8>,
    effort: u8,
) -> Vec<Vec<u8>> {
    let rows = pack_rows(px, w, h, fmt, index);
    let bpp = if fmt.bit_depth < 8 { 1 } else { fmt.channels };
    let zero = vec![0u8; rows.first().map_or(0, |r| r.len())];
    let none = || {
        let mut out = Vec::with_capacity(rows.len() * (zero.len() + 1));
        for r in &rows {
            filter_row(0, r, &zero, bpp, &mut out);
        }
        out
    };
    let adaptive = || {
        let mut out = Vec::with_capacity(rows.len() * (zero.len() + 1));
        let mut tmp = Vec::with_capacity(zero.len() + 1);
        for (y, r) in rows.iter().enumerate() {
            let prev = if y == 0 { &zero } else { &rows[y - 1] };
            let mut best: (u64, u8) = (u64::MAX, 0);
            for ft in 0..5u8 {
                tmp.clear();
                filter_row(ft, r, prev, bpp, &mut tmp);
                let s: u64 = tmp[1..].iter().map(|&v| (v as i8).unsigned_abs() as u64).sum();
                if s < best.0 {
                    best = (s, ft);
                }
            }
            filter_row(best.1, r, prev, bpp, &mut out);
        }
        out
    };
    let uniform = |ft: u8| {
        let mut out = Vec::with_capacity(rows.len() * (zero.len() + 1));
        for (y, r) in rows.iter().enumerate() {
            filter_row(ft, r, if y == 0 { &zero } else { &rows[y - 1] }, bpp, &mut out);
        }
        out
    };
    let indexed = fmt.color_type == 3;
    match (effort, indexed) {
        (1, true) => vec![none()],
        (1, false) => vec![adaptive()],
        (2, _) => vec![none(), adaptive()],
        // Max effort: also every single-filter strategy (often wins on flat or sprite content).
        _ => vec![none(), adaptive(), uniform(1), uniform(2), uniform(3), uniform(4)],
    }
}

fn zlib(data: &[u8], level: u32) -> Vec<u8> {
    let mut e = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::new(level));
    e.write_all(data).expect("in-memory write");
    e.finish().expect("in-memory write")
}

fn zopfli_zlib(data: &[u8], iterations: u64) -> Vec<u8> {
    let opts = zopfli::Options {
        iteration_count: std::num::NonZeroU64::new(iterations.max(1)).unwrap(),
        ..Default::default()
    };
    let mut out = Vec::new();
    zopfli::compress(opts, zopfli::Format::Zlib, data, &mut out).expect("in-memory write");
    out
}

/// Zopfli iterations so that max effort stays near ~10 s regardless of job size. A hard
/// wall-clock deadline ([`ZOPFLI_BUDGET`]) backs this estimate up, because Zopfli speed varies a
/// lot with content (long runs of transparent pixels are slow).
/// Zopfli costs roughly `iterations × raw_bytes`; the constant was measured on the dev box
/// (see docs/knowledge/benchmarks.md) and divided across rayon threads.
pub fn zopfli_iterations(raw_bytes: usize) -> u64 {
    const BYTE_ITERS_PER_SEC_PER_THREAD: f64 = 0.15e6;
    let budget_secs = ZOPFLI_BUDGET.as_secs_f64();
    let threads = rayon::current_num_threads().max(1) as f64;
    let iters = budget_secs * BYTE_ITERS_PER_SEC_PER_THREAD * threads / raw_bytes.max(1) as f64;
    iters.floor().clamp(1.0, 15.0) as u64
}

fn chunk(out: &mut Vec<u8>, ty: &[u8; 4], data: &[u8]) {
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    out.extend_from_slice(ty);
    out.extend_from_slice(data);
    let mut h = crc32fast::Hasher::new();
    h.update(ty);
    h.update(data);
    out.extend_from_slice(&h.finalize().to_be_bytes());
}
