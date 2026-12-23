//! Lottie JSON (base64 data-URI image assets) and dotLottie v2 (zip: manifest.json, a/, i/).
//!
//! The pictures can hold more pixels than the canvas (`lottie_detail`); each layer is scaled down to fit it.
//!
//! Raw frames have no inter-frame delta in Lottie, so two layer layouts are built:
//! * **full**: one image layer per (merged) frame, identical images share one asset;
//! * **patch** (opaque sequences, `delta` on): a per-pixel-mode background layer spanning the
//!   whole animation plus small cropped patch layers on top. Shipped only if smaller.

use crate::apng;
use crate::quant;
use crate::settings::{quality_to_colors, quality_to_tolerance, LottieImage, Settings};
use crate::webp as webpenc;
use crate::{Cancel, Result};
use base64::Engine;
use image::RgbaImage;
use rayon::prelude::*;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::hash::{Hash, Hasher};
use std::io::Write;

pub struct LottieOut {
    pub json: Option<Vec<u8>>,
    pub dotlottie: Option<Vec<u8>>,
    pub layout: &'static str,
    pub assets: usize,
    pub layers: usize,
    pub notes: Vec<String>,
}

struct Layer {
    asset: usize,
    x: u32,
    y: u32,
    ip: u32,
    op: u32,
}

/// Zopfli iterations, the time they must end by, and whether only the size counts.
type Budget = (Option<u64>, Option<std::time::Instant>, bool);

struct Encoded {
    bytes: Vec<u8>,
    ext: &'static str,
    mime: &'static str,
}

/// `frames` may be larger than `canvas`; the layers then shrink them to it.
pub fn build(
    frames: &[RgbaImage],
    durations: &[u32],
    canvas: (u32, u32),
    s: &Settings,
    want_json: bool,
    want_zip: bool,
    quality: u8,
) -> Result<LottieOut> {
    let (w, h) = canvas;
    let (fw, fh) = frames[0].dimensions();
    // Canvas pixels per stored pixel. Whole numbers are written as such, so a 1:1 file stays compact.
    let (kx, ky) = (w as f64 / fw as f64, h as f64 / fh as f64);
    let num = |v: f64| if v.fract() == 0.0 { json!(v as i64) } else { json!((v * 1e6).round() / 1e6) };
    let total: u32 = durations.iter().sum();
    let opaque = frames.iter().all(|f| f.pixels().all(|p| p.0[3] == 255));
    let mut notes = Vec::new();

    let full = layout_full(frames, durations, s.dedupe);
    let mut chosen = (full, "full");
    if s.delta && opaque && frames.len() > 1 {
        let patch = layout_patch(frames, durations, quality_to_tolerance(quality), s.dedupe);
        // Size check at a fast effort before committing.
        let size = |l: &(Vec<RgbaImage>, Vec<Layer>)| -> usize {
            l.0.par_iter().map(|img| encode_asset(img, s, quality, 1, opaque, (None, None, true)).bytes.len()).sum()
        };
        let (a, b) = rayon::join(|| size(&chosen.0), || size(&patch));
        s.cancel.check()?;
        if b < a {
            chosen = (patch, "patch");
        } else {
            notes.push(format!("Lottie: whole frames were smaller than base + changes layers ({a} vs {b} bytes), so whole frames were used"));
        }
    } else if s.delta && !opaque {
        notes.push("Lottie: the frames are transparent, so each frame is stored whole (the smaller background + changes layout only works on opaque frames)".into());
    }
    let ((images, layers), layout) = chosen;
    // One Zopfli time budget shared by all assets (not one budget per asset).
    let raw: usize = images.iter().map(|i| i.as_raw().len()).sum();
    let zi = Some(apng::zopfli_iterations(raw));
    let deadline = Some(std::time::Instant::now() + apng::ZOPFLI_BUDGET);
    let encoded: Vec<Encoded> = images
        .par_iter()
        .map(|img| {
            s.cancel.check()?;
            Ok(encode_asset(img, s, quality, s.effort, opaque, (zi, deadline, s.target_kb.is_some())))
        })
        .collect::<Result<_>>()?;
    if s.lottie_image == LottieImage::Jpeg && !opaque {
        notes.push("lottie: JPEG has no alpha; transparent frames were stored as PNG/WebP instead".into());
    }
    if encoded.iter().any(|e| e.ext == "webp") {
        notes.push(
            "Lottie: some images are stored as WebP because it is smaller; very old Lottie players cannot show WebP, so pick PNG under Formats → Images inside Lottie (CLI/API: lottie_image=png) if you need them"
                .into(),
        );
    }

    let doc = |embedded: bool| -> Value {
        let assets: Vec<Value> = encoded
            .iter()
            .enumerate()
            .map(|(i, e)| {
                let img = &images[i];
                if embedded {
                    let b64 = base64::engine::general_purpose::STANDARD.encode(&e.bytes);
                    json!({"id": format!("img_{i}"), "w": img.width(), "h": img.height(), "u": "", "p": format!("data:{};base64,{}", e.mime, b64), "e": 1})
                } else {
                    json!({"id": format!("img_{i}"), "w": img.width(), "h": img.height(), "u": "/i/", "p": format!("img_{i}.{}", e.ext), "e": 0})
                }
            })
            .collect();
        let layer_json: Vec<Value> = layers
            .iter()
            .enumerate()
            .map(|(i, l)| {
                json!({
                    "ddd": 0, "ind": i + 1, "ty": 2, "nm": format!("frame_{i}"), "refId": format!("img_{}", l.asset),
                    "sr": 1, "ao": 0, "bm": 0, "ip": l.ip, "op": l.op, "st": 0,
                    "ks": {
                        "o": {"a": 0, "k": 100}, "r": {"a": 0, "k": 0},
                        "p": {"a": 0, "k": [num(l.x as f64 * kx), num(l.y as f64 * ky), 0]}, "a": {"a": 0, "k": [0, 0, 0]},
                        "s": {"a": 0, "k": [num(100.0 * kx), num(100.0 * ky), 100]}
                    }
                })
            })
            .collect();
        json!({
            "v": "5.7.4", "fr": s.fps, "ip": 0, "op": total, "w": w, "h": h, "nm": s.name, "ddd": 0,
            "assets": assets, "layers": layer_json, "markers": [],
            "meta": {"g": concat!("janimate ", env!("CARGO_PKG_VERSION"))}
        })
    };

    let json_bytes = if want_json { Some(serde_json::to_vec(&doc(true))?) } else { None };
    let zip_bytes = if want_zip {
        let anim = serde_json::to_vec(&doc(false))?;
        let manifest = json!({
            "version": "2",
            "generator": concat!("janimate ", env!("CARGO_PKG_VERSION")),
            "animations": [{"id": s.name}]
        });
        let mut zw = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        let deflate = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated)
            .compression_level(Some(9));
        let stored = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
        zw.start_file("manifest.json", deflate)?;
        zw.write_all(&serde_json::to_vec(&manifest)?)?;
        zw.start_file(format!("a/{}.json", s.name), deflate)?;
        zw.write_all(&anim)?;
        for (i, e) in encoded.iter().enumerate() {
            zw.start_file(format!("i/img_{i}.{}", e.ext), stored)?;
            zw.write_all(&e.bytes)?;
        }
        Some(zw.finish()?.into_inner())
    } else {
        None
    };
    Ok(LottieOut { json: json_bytes, dotlottie: zip_bytes, layout, assets: images.len(), layers: layers.len(), notes })
}

fn img_hash(img: &RgbaImage) -> u64 {
    let mut h = std::collections::hash_map::DefaultHasher::new();
    img.dimensions().hash(&mut h);
    img.as_raw().hash(&mut h);
    h.finish()
}

/// Intern `img` into `images`, returning its asset index (identical images share one asset).
fn intern(images: &mut Vec<RgbaImage>, seen: &mut HashMap<u64, Vec<usize>>, img: RgbaImage, dedupe: bool) -> usize {
    if dedupe {
        let key = img_hash(&img);
        if let Some(c) = seen.get(&key) {
            if let Some(&i) = c.iter().find(|&&i| images[i] == img) {
                return i;
            }
        }
        seen.entry(key).or_default().push(images.len());
    }
    images.push(img);
    images.len() - 1
}

fn layout_full(frames: &[RgbaImage], durations: &[u32], dedupe: bool) -> (Vec<RgbaImage>, Vec<Layer>) {
    let mut images = Vec::new();
    let mut seen = HashMap::new();
    let mut layers = Vec::new();
    let mut t = 0;
    for (f, d) in frames.iter().zip(durations) {
        let asset = intern(&mut images, &mut seen, f.clone(), dedupe);
        layers.push(Layer { asset, x: 0, y: 0, ip: t, op: t + d });
        t += d;
    }
    (images, layers)
}

/// Duration-weighted per-pixel mode across frames.
pub fn mode_background(frames: &[RgbaImage], durations: &[u32]) -> RgbaImage {
    let (w, h) = frames[0].dimensions();
    let rows: Vec<Vec<u8>> = (0..h)
        .into_par_iter()
        .map(|y| {
            let mut row = Vec::with_capacity(w as usize * 4);
            let mut counts: Vec<([u8; 4], u32)> = Vec::new();
            for x in 0..w {
                counts.clear();
                for (f, d) in frames.iter().zip(durations) {
                    let c = f.get_pixel(x, y).0;
                    match counts.iter_mut().find(|e| e.0 == c) {
                        Some(e) => e.1 += d,
                        None => counts.push((c, *d)),
                    }
                }
                let best = counts.iter().max_by_key(|e| e.1).unwrap().0;
                row.extend_from_slice(&best);
            }
            row
        })
        .collect();
    RgbaImage::from_raw(w, h, rows.concat()).unwrap()
}

fn layout_patch(frames: &[RgbaImage], durations: &[u32], tol: u8, dedupe: bool) -> (Vec<RgbaImage>, Vec<Layer>) {
    let (w, h) = frames[0].dimensions();
    let total: u32 = durations.iter().sum();
    let bg = mode_background(frames, durations);
    let mut images = Vec::new();
    let mut seen = HashMap::new();
    let bg_asset = intern(&mut images, &mut seen, bg.clone(), dedupe);
    let mut patches = Vec::new();
    let mut t = 0;
    for (f, d) in frames.iter().zip(durations) {
        let (mut x0, mut y0, mut x1, mut y1) = (u32::MAX, u32::MAX, 0, 0);
        for (x, y, p) in f.enumerate_pixels() {
            let b = bg.get_pixel(x, y).0;
            if (0..3).any(|c| (p.0[c] as i16 - b[c] as i16).unsigned_abs() > tol as u16) {
                x0 = x0.min(x);
                y0 = y0.min(y);
                x1 = x1.max(x);
                y1 = y1.max(y);
            }
        }
        if x0 != u32::MAX {
            // Pixels that match the background become transparent: the background layer shows through.
            let mut crop = image::imageops::crop_imm(f, x0, y0, x1 - x0 + 1, y1 - y0 + 1).to_image();
            for (cx, cy, p) in crop.enumerate_pixels_mut() {
                let b = bg.get_pixel(x0 + cx, y0 + cy).0;
                if (0..3).all(|c| (p.0[c] as i16 - b[c] as i16).unsigned_abs() <= tol as u16) {
                    p.0 = [0, 0, 0, 0];
                }
            }
            let asset = intern(&mut images, &mut seen, crop, dedupe);
            patches.push(Layer { asset, x: x0, y: y0, ip: t, op: t + d });
        }
        t += d;
    }
    // Lottie draws the first layer on top: patches first, background last.
    patches.push(Layer { asset: bg_asset, x: 0, y: 0, ip: 0, op: total.max(1) });
    let _ = (w, h);
    (images, patches)
}

fn png_asset(
    img: &RgbaImage,
    pal: Option<&quant::Palette>,
    effort: u8,
    zi: Option<u64>,
    dl: Option<std::time::Instant>,
    cancel: &Cancel,
) -> Vec<u8> {
    apng::encode_still(img, pal, effort, zi, dl, cancel)
}

fn jpeg_asset(img: &RgbaImage, quality: u8) -> Option<Vec<u8>> {
    let rgb: Vec<u8> = img.pixels().flat_map(|p| [p.0[0], p.0[1], p.0[2]]).collect();
    let mut buf = Vec::new();
    let enc = jpeg_encoder::Encoder::new(&mut buf, quality.clamp(1, 100));
    enc.encode(&rgb, img.width() as u16, img.height() as u16, jpeg_encoder::ColorType::Rgb).ok()?;
    Some(buf)
}

/// Encode one picture. Below quality 100, Auto weighs looks against size (see [`quant::best_trade`]); with
/// `smallest` (a size limit is set) only the size counts.
fn encode_asset(img: &RgbaImage, s: &Settings, quality: u8, effort: u8, opaque: bool, budget: Budget) -> Encoded {
    let (zi, deadline, smallest) = budget;
    let of_png = |bytes| Encoded { bytes, ext: "png", mime: "image/png" };
    let of_webp = |bytes| Encoded { bytes, ext: "webp", mime: "image/webp" };
    let one = std::slice::from_ref(img);
    let exact = quant::exact_palette(one, 256);
    let lossless = quality >= 100 || exact.is_some();
    // The picture in at most 256 colours, unless it already is or must stay exact.
    let reduced = (!lossless).then(|| {
        let pal =
            quant::build_palette(one, quality_to_colors(quality).min(s.max_colors.unwrap_or(256) as usize), effort);
        let q = quant::remap(one, &pal, s.dither).remove(0);
        (q, pal)
    });
    let png = || match &reduced {
        Some((q, pal)) => of_png(png_asset(q, Some(pal), effort, zi, deadline, &s.cancel)),
        None => of_png(png_asset(img, exact.as_ref(), effort, zi, deadline, &s.cancel)),
    };
    let webp = |i: &RgbaImage, q: u8| webpenc::encode_still(i, q, effort).ok().map(of_webp);
    let jpeg = || {
        let b = opaque.then(|| jpeg_asset(img, quality)).flatten()?;
        Some(Encoded { bytes: b, ext: "jpg", mime: "image/jpeg" })
    };
    match s.lottie_image {
        LottieImage::Png => png(),
        LottieImage::Webp if quality >= 100 => webp(img, 100).unwrap_or_else(png),
        LottieImage::Jpeg => jpeg().or_else(|| webp(img, quality)).unwrap_or_else(png),
        LottieImage::Webp | LottieImage::Auto => {
            let auto = s.lottie_image == LottieImage::Auto;
            let mut cands: Vec<(Encoded, f64)> = Vec::new();
            let best = f64::INFINITY;
            // Same pixels as PNG and as lossless WebP: only the smaller of the two is interesting.
            let (still, db) = match &reduced {
                Some((q, _)) => (q, quant::psnr(img, q)),
                None => (img, best),
            };
            if auto {
                cands.push((png(), db));
            }
            if s.cancel.is_cancelled() {
                return png(); // skipped at once; the caller drops it
            }
            cands.extend(webp(still, 100).map(|e| (e, db)));
            if quality < 100 {
                let shown = |e: &Encoded| match e.ext {
                    "webp" => webpenc::decode(&e.bytes).map(|mut v| v.remove(0)),
                    _ => image::load_from_memory(&e.bytes).ok().map(|i| i.into_rgba8()),
                };
                let mut lossy: Vec<Encoded> = webp(img, quality).into_iter().collect();
                if auto {
                    lossy.extend(jpeg());
                }
                for e in lossy {
                    let db = shown(&e).map_or(0.0, |i| quant::psnr(img, &i));
                    cands.push((e, db));
                }
                // Fully lossless only has a chance on fairly flat art; on busy pictures it is slow and far too big.
                if reduced.is_some() && quant::is_flat_art(img) {
                    cands.extend(webp(img, 100).map(|e| (e, best)));
                }
            }
            let sizes: Vec<(usize, f64)> =
                cands.iter().map(|(e, db)| (e.bytes.len(), if smallest { 0.0 } else { *db })).collect();
            if cands.is_empty() {
                return png();
            }
            cands.swap_remove(quant::best_trade(&sizes)).0
        }
    }
}
