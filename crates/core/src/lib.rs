//! janimate core: image sequence → APNG, Lottie JSON, dotLottie v2 and animated WebP.
//!
//! Entry point: [`render`]. Pure engine, no web code.

pub mod apng;
mod cancel;
pub mod decode;
pub mod lottie;
pub mod quant;
pub mod resize;
pub mod settings;
pub mod webp;

pub use cancel::Cancel;
pub use decode::InputFile;
pub use settings::{Dither, Fit, Format, LottieImage, Place, Settings};

use image::RgbaImage;
use rayon::prelude::*;
use serde::Serialize;
use settings::{quality_to_colors, quality_to_tolerance};
use std::time::Instant;

pub const MAX_FRAMES: usize = 3000;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("could not decode {0}: {1}")]
    Decode(String, String),
    #[error("invalid input: {0}")]
    Invalid(String),
    #[error("the export was stopped")]
    Cancelled,
    #[error("encode failed: {0}")]
    Encode(String),
    #[error(transparent)]
    Io(#[from] std::io::Error),
    #[error(transparent)]
    Json(#[from] serde_json::Error),
    #[error(transparent)]
    Zip(#[from] zip::result::ZipError),
}
pub type Result<T> = std::result::Result<T, Error>;

#[derive(Debug, Clone, Serialize)]
pub struct Output {
    pub name: String,
    pub format: Format,
    pub mime: &'static str,
    pub size: usize,
    /// Quality actually used (differs from the request when a target size was searched).
    pub quality: u8,
    pub encode_ms: u64,
    /// Pixel size of this output (differs between outputs when several sizes were requested).
    pub width: u32,
    pub height: u32,
    pub note: Option<String>,
    #[serde(skip)]
    pub bytes: Vec<u8>,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct Stats {
    pub frames_in: usize,
    /// Frames after reverse/ping-pong, before merging.
    pub frames_timeline: usize,
    /// Distinct consecutive frames actually encoded.
    pub frames_unique: usize,
    pub width: u32,
    pub height: u32,
    pub source_bytes: usize,
    pub decode_ms: u64,
    pub total_ms: u64,
    pub duration_ms: u64,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct Report {
    pub outputs: Vec<Output>,
    pub warnings: Vec<String>,
    pub stats: Stats,
}

/// Progress callback: fraction 0..=1 and a short stage label.
pub type Progress<'a> = &'a (dyn Fn(f32, &str) + Sync);

/// Decoded, fitted, ordered frames plus their durations in ticks (1 tick = 1/fps s).
pub struct Timeline {
    pub frames: Vec<RgbaImage>,
    pub durations: Vec<u32>,
}

/// Longest side of the pictures inside a Lottie when their detail is chosen automatically.
const LOTTIE_AUTO_SIDE: f64 = 1024.0;

/// Pixel size of the pictures inside a Lottie with a `w`×`h` canvas (see [`Settings::lottie_detail`]).
pub fn lottie_picture_size(files: &[InputFile], s: &Settings, w: u32, h: u32) -> (u32, u32) {
    let longest = w.max(h) as f64;
    let mut k = match s.lottie_detail as f64 {
        d if d >= 1.0 => d,
        _ => (if s.is_lossless() { 4.0 } else { 3.0f64 }).min(LOTTIE_AUTO_SIDE / longest),
    };
    // Stored pixels beyond those of the source would only make the file bigger. Vector input has no such limit.
    let source = files
        .iter()
        .map(|f| match decode::probe_size(&f.name, &f.bytes) {
            Ok(_) if decode::is_svg(&f.name, &f.bytes) => 8.0,
            Ok((sw, sh)) => {
                let (x, y) = (sw as f64 / w as f64, sh as f64 / h as f64);
                let most = if s.fit == Fit::Cover { x.min(y) } else { x.max(y) };
                most / s.place.scale as f64
            }
            Err(_) => 1.0,
        })
        .fold(1.0, f64::max);
    k = k.min(source).min(resize::MAX_SIDE / longest).max(1.0);
    (((w as f64) * k).round() as u32, ((h as f64) * k).round() as u32)
}

/// Whether every frame, fitted inside `canvas`, covers it completely.
fn fills(files: &[InputFile], (w, h): (u32, u32)) -> bool {
    files.iter().all(|f| {
        decode::probe_size(&f.name, &f.bytes).is_ok_and(|(sw, sh)| {
            let k = (w as f64 / sw as f64).min(h as f64 / sh as f64);
            (sw as f64 * k).round() as u32 >= w && (sh as f64 * k).round() as u32 >= h
        })
    })
}

fn check_length(ticks: usize) -> Result<()> {
    if ticks > MAX_FRAMES {
        return Err(Error::Invalid(format!("too many frames after expanding animations ({ticks} > {MAX_FRAMES})")));
    }
    Ok(())
}

/// Decode, resize/fit, flatten, reverse/ping-pong and merge identical consecutive frames.
pub fn prepare(files: &[InputFile], s: &Settings, progress: Progress) -> Result<(Timeline, Stats)> {
    if files.is_empty() {
        return Err(Error::Invalid("no frames".into()));
    }
    if files.len() > MAX_FRAMES {
        return Err(Error::Invalid(format!("too many frames ({} > {MAX_FRAMES})", files.len())));
    }
    let t0 = Instant::now();
    let first = &files[0];
    let src_size = decode::probe_size(&first.name, &first.bytes)?;
    let (w, h) = resize::canvas_size(src_size, s.width, s.height, s.scale_pct);
    let done = std::sync::atomic::AtomicUsize::new(0);
    let n = files.len();
    let bg = s.background_rgb();
    // Every picture with the number of ticks it stays on screen.
    let per_file: Vec<Vec<(RgbaImage, u32)>> = files
        .par_iter()
        .map(|f| {
            s.cancel.check()?;
            let finish = |mut img: RgbaImage| {
                if let Some(bg) = bg {
                    resize::flatten(&mut img, bg);
                }
                resize::clean_transparent(&mut img);
                img
            };
            let mut shots = Vec::new();
            if decode::is_svg(&f.name, &f.bytes) {
                shots.push((finish(decode::render_svg(&f.bytes, w, h, s.fit, s.place)?), 1));
            } else {
                // Animated GIF / WebP / APNG inputs expand into all their frames, one at a time: only the fitted
                // pictures are kept. Their own delays become whole ticks at the output fps.
                let mut ticks_so_far = 0;
                decode::each_frame(&f.name, &f.bytes, |img, delay_ms| {
                    s.cancel.check()?;
                    let ticks = delay_ms.map_or(1, |ms| ((ms * s.fps as f64 / 1000.0).round() as u32).clamp(1, 1000));
                    ticks_so_far += ticks as usize;
                    check_length(ticks_so_far)?;
                    shots.push((finish(resize::place_into(&img, w, h, s.fit, s.place)), ticks));
                    Ok(())
                })?;
            }
            let k = done.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1;
            progress(0.3 * k as f32 / n as f32, "decoding");
            Ok(shots)
        })
        .collect::<Result<_>>()?;
    let mut shots: Vec<(RgbaImage, u32)> = per_file.into_iter().flatten().collect();
    let ticks = |shots: &[(RgbaImage, u32)]| shots.iter().map(|s| s.1 as usize).sum::<usize>();
    let frames_in = ticks(&shots);
    check_length(frames_in)?;
    if s.reverse {
        shots.reverse();
    }
    if s.pingpong && frames_in > 2 {
        // Back again without repeating the last and the first tick.
        let mut back: Vec<_> = shots.iter().rev().cloned().collect();
        let last = back.len() - 1;
        back[0].1 -= 1;
        back[last].1 -= 1;
        shots.extend(back.into_iter().filter(|(_, ticks)| *ticks > 0));
    }
    let frames_timeline = ticks(&shots);
    let mut out = Timeline { frames: Vec::with_capacity(shots.len()), durations: Vec::with_capacity(shots.len()) };
    for (img, ticks) in shots {
        if !s.dedupe {
            out.frames.extend(std::iter::repeat_n(img, ticks as usize));
            out.durations.resize(out.frames.len(), 1);
            continue;
        }
        match out.durations.last_mut() {
            Some(d) if out.frames.last() == Some(&img) => *d += ticks,
            _ => {
                out.frames.push(img);
                out.durations.push(ticks);
            }
        }
    }
    let stats = Stats {
        frames_in,
        frames_timeline,
        frames_unique: out.frames.len(),
        width: w,
        height: h,
        source_bytes: files.iter().map(|f| f.bytes.len()).sum(),
        decode_ms: t0.elapsed().as_millis() as u64,
        total_ms: 0,
        duration_ms: (frames_timeline as f64 * 1000.0 / s.fps as f64).round() as u64,
    };
    Ok((out, stats))
}

/// Encode APNG at a given quality. Returns bytes and an optional note for the user.
pub fn encode_apng(tl: &Timeline, s: &Settings, quality: u8, effort: u8) -> (Vec<u8>, Option<String>) {
    let enc = |frames: &[RgbaImage], pal: Option<&quant::Palette>, tol: u8, effort: u8| {
        apng::encode(&apng::ApngParams {
            frames,
            durations: &tl.durations,
            fps: s.fps,
            loops: s.loop_count,
            palette: pal,
            tolerance: tol,
            delta: s.delta,
            effort,
            zopfli_iters: None,
            deadline: None,
            cancel: &s.cancel,
        })
        .0
    };
    // Few colours: an exact palette is lossless and almost always smallest.
    // A max-colours cap only applies to lossy output; lossless always keeps every colour.
    let cap = if quality >= 100 { 256 } else { s.max_colors.map_or(256, |c| c as usize).min(256) };
    if let Some(pal) = quant::exact_palette(&tl.frames, cap) {
        let note = Some(format!("exact {}-colour palette (lossless colours)", pal.len()));
        let lossless = enc(&tl.frames, Some(&pal), 0, effort);
        if quality >= 100 {
            return (lossless, note);
        }
        // Tolerance can still drop near-identical pixels, but never ship it if it is larger.
        let lossy = enc(&tl.frames, Some(&pal), quality_to_tolerance(quality), effort);
        return (if lossy.len() < lossless.len() { lossy } else { lossless }, note);
    }
    if quality >= 100 {
        return (enc(&tl.frames, None, 0, effort), None);
    }
    let tol = quality_to_tolerance(quality);
    let colors = quality_to_colors(quality).min(s.max_colors.unwrap_or(256) as usize);
    let probe_effort = effort.min(2);
    if s.cancel.is_cancelled() {
        return (Vec::new(), None); // the caller checks and drops it
    }
    let pal = quant::build_palette(&tl.frames, colors, s.effort);
    let qframes = quant::remap(&tl.frames, &pal, s.dither);
    // Compare palette vs true-colour (with tolerance) vs lossless at the same effort.
    let ((pal_probe, tc_probe), lossless_probe) = rayon::join(
        || rayon::join(|| enc(&qframes, Some(&pal), tol, probe_effort), || enc(&tl.frames, None, tol, probe_effort)),
        || enc(&tl.frames, None, 0, probe_effort),
    );
    let use_palette = pal_probe.len() <= tc_probe.len();
    let mut note = (!use_palette).then(|| {
        format!(
            "true-colour delta APNG was smaller than a {}-colour palette ({} vs {} bytes), so it was used",
            pal.len(),
            tc_probe.len(),
            pal_probe.len()
        )
    });
    let lossy = if effort == probe_effort {
        if use_palette {
            pal_probe
        } else {
            tc_probe
        }
    } else if use_palette {
        enc(&qframes, Some(&pal), tol, effort)
    } else {
        enc(&tl.frames, None, tol, effort)
    };
    // Hard rule: never ship a lossy file larger than the lossless one.
    if lossy.len() > lossless_probe.len() {
        let ll = if effort == probe_effort { lossless_probe } else { enc(&tl.frames, None, 0, effort) };
        note = Some("lossless was not larger than lossy, so the lossless APNG was shipped".into());
        return (ll, note);
    }
    (lossy, note)
}

fn encode_webp(tl: &Timeline, s: &Settings, quality: u8, effort: u8) -> Result<(Vec<u8>, Option<String>)> {
    let anim = |frames: &[RgbaImage], q: u8, e: u8| {
        webp::encode_anim(frames, &tl.durations, s.fps, s.loop_count, q, e, &s.cancel)
    };
    if quality >= 100 {
        return Ok((anim(&tl.frames, 100, effort)?, None));
    }
    // Three ways: lossy WebP (smooth, a little soft), a palette stored losslessly (crisp), fully lossless.
    let colors = quality_to_colors(quality).min(s.max_colors.unwrap_or(256) as usize);
    let (lossy, (palette, lossless)) = rayon::join(
        || anim(&tl.frames, quality, effort),
        || {
            rayon::join(
                || {
                    let pal = quant::build_palette(&tl.frames, colors, s.effort);
                    let q = quant::remap(&tl.frames, &pal, s.dither);
                    anim(&q, 100, effort.min(2)).map(|b| (b, mean_psnr(&tl.frames, &q)))
                },
                || anim(&tl.frames, 100, effort.min(2)),
            )
        },
    );
    let (lossy, (palette, palette_db), lossless) = (lossy?, palette?, lossless?);
    if lossless.len() <= lossy.len().min(palette.len()) {
        return Ok((lossless, Some("lossless WebP was not larger than lossy, so it was shipped".into())));
    }
    let crisp = if s.target_kb.is_some() {
        palette.len() < lossy.len()
    } else {
        // A frame count that differs means players merge frames; then only the size can be compared.
        let shown = webp::decode(&lossy).filter(|f| f.len() == tl.frames.len());
        let lossy_db = shown.map_or(palette_db, |f| mean_psnr(&tl.frames, &f));
        quant::best_trade(&[(lossy.len(), lossy_db), (palette.len(), palette_db)]) == 1
    };
    if crisp {
        return Ok((palette, Some(format!("up to {colors} colours stored losslessly: sharper than lossy WebP here"))));
    }
    Ok((lossy, None))
}

fn mean_psnr(a: &[RgbaImage], b: &[RgbaImage]) -> f64 {
    let sum: f64 = a.par_iter().zip(b).map(|(a, b)| quant::psnr(a, b).min(60.0)).sum();
    sum / a.len().max(1) as f64
}

type EncFn<'a> = dyn Fn(u8, u8) -> Result<(Vec<u8>, Option<String>)> + Sync + 'a;

/// Encode at `quality`; if a target size is set and missed, binary-search quality downwards.
fn with_target(
    s: &Settings,
    warnings: &mut Vec<String>,
    label: &str,
    f: &EncFn,
    measure: &dyn Fn(&[u8]) -> usize,
) -> Result<(Vec<u8>, Option<String>, u8)> {
    s.cancel.check()?;
    let (bytes, note) = f(s.quality, s.effort)?;
    s.cancel.check()?;
    let Some(target) = s.target_kb.map(|k| k as usize * 1024) else {
        return Ok((bytes, note, s.quality));
    };
    if measure(&bytes) <= target {
        return Ok((bytes, note, s.quality));
    }
    let search_effort = s.effort.min(2);
    let (mut lo, mut hi) = (1u8, s.quality.min(99));
    let mut best: Option<(Vec<u8>, Option<String>, u8)> = None;
    let mut smallest: (Vec<u8>, Option<String>, u8) = (bytes, note, s.quality);
    while lo <= hi {
        s.cancel.check()?;
        let mid = lo + (hi - lo) / 2;
        let (b, n) = f(mid, search_effort)?;
        s.cancel.check()?;
        if measure(&b) < measure(&smallest.0) {
            smallest = (b.clone(), n.clone(), mid);
        }
        if measure(&b) <= target {
            best = Some((b, n, mid));
            lo = mid + 1;
        } else {
            if mid == 1 {
                break;
            }
            hi = mid - 1;
        }
    }
    match best {
        Some((b, n, q)) => {
            if search_effort < s.effort {
                let (b2, n2) = f(q, s.effort)?;
                s.cancel.check()?;
                if measure(&b2) <= measure(&b) {
                    return Ok((b2, n2, q));
                }
            }
            Ok((b, n, q))
        }
        None => {
            warnings.push(format!(
                "{label}: could not reach {} KB even at quality 1; shipped the smallest result",
                target / 1024
            ));
            Ok(smallest)
        }
    }
}

/// Run the whole pipeline.
pub fn render(files: &[InputFile], settings: &Settings, progress: Progress) -> Result<Report> {
    let s = settings.clone().normalized();
    if s.sizes.is_empty() {
        return render_one(files, &s, progress);
    }
    // Several sizes: render the main size, then each extra size as a fixed width×height,
    // and suffix every file name with its pixel size so they can sit side by side.
    let t0 = Instant::now();
    let first = files.first().ok_or_else(|| Error::Invalid("no frames".into()))?;
    let (bw, bh) = resize::wanted_size(decode::probe_size(&first.name, &first.bytes)?, s.width, s.height, s.scale_pct);
    let mut runs = Vec::new();
    if !s.skip_main {
        runs.push((resize::limit_size(bw, bh), 1.0f32));
    }
    for f in &s.sizes {
        let wh = resize::limit_size((bw * *f as f64).round(), (bh * *f as f64).round());
        // Files named by density stay apart even when the limit makes two of them the same size.
        if s.base_density.is_some() || !runs.iter().any(|(r, _)| *r == wh) {
            runs.push((wh, *f));
        }
    }
    let n = runs.len() as f32;
    let mut report = Report::default();
    for (i, ((w, h), factor)) in runs.iter().enumerate() {
        let si = Settings { width: Some(*w), height: Some(*h), scale_pct: None, sizes: Vec::new(), ..s.clone() };
        let p = |f: f32, stage: &str| progress((i as f32 + f) / n, &format!("{w}×{h}: {stage}"));
        let mut r = render_one(files, &si, &p)?;
        for o in &mut r.outputs {
            o.name = match s.base_density {
                Some(d) => format!("{}@{}x.{}", s.name, density_label(d * factor), o.format.ext()),
                None => format!("{}-{w}x{h}.{}", s.name, o.format.ext()),
            };
        }
        if i == 0 {
            report.stats = r.stats;
        }
        report.outputs.extend(r.outputs);
        for w in r.warnings {
            if !report.warnings.contains(&w) {
                report.warnings.push(w);
            }
        }
    }
    report.stats.total_ms = t0.elapsed().as_millis() as u64;
    Ok(report)
}

/// `3.0` → "3", `1.5` → "1.5", `0.6667` → "0.67": short, file-name-safe density labels.
fn density_label(d: f32) -> String {
    let r = (d * 100.0).round() / 100.0;
    let t = format!("{r:.2}");
    t.trim_end_matches('0').trim_end_matches('.').to_string()
}

fn render_one(files: &[InputFile], s: &Settings, progress: Progress) -> Result<Report> {
    let t0 = Instant::now();
    let s = s.clone();
    let mut warnings = Vec::new();
    if s.fps > 100.0 {
        warnings.push(format!(
            "{} fps means frame delays under 10 ms; browsers clamp these, so playback will be slower",
            s.fps
        ));
    }
    let (tl, mut stats) = prepare(files, &s, progress)?;
    if s.formats.contains(&Format::Lottie) || s.formats.contains(&Format::Dotlottie) {
        let (lw, lh) = lottie_picture_size(files, &s, stats.width, stats.height);
        let px = lw as usize * lh as usize * tl.frames.len();
        if px > 60_000_000 {
            warnings.push("very large Lottie: image-sequence Lottie files decode every frame as a bitmap; consider fewer frames, a smaller size or less picture detail".into());
        }
    }
    let mut outputs = Vec::new();
    let nfmt = s.formats.len() as f32;
    let mut lottie_done = false;
    for (i, fmt) in s.formats.iter().enumerate() {
        progress(0.3 + 0.7 * i as f32 / nfmt, &format!("encoding {fmt:?}").to_lowercase());
        let te = Instant::now();
        match fmt {
            Format::Apng => {
                let f = |q: u8, e: u8| Ok(encode_apng(&tl, &s, q, e));
                let (bytes, note, q) = with_target(&s, &mut warnings, "apng", &f, &|b| b.len())?;
                outputs.push(out(&s, *fmt, bytes, q, te, note));
            }
            Format::Webp => {
                let f = |q: u8, e: u8| encode_webp(&tl, &s, q, e);
                let (bytes, note, q) = with_target(&s, &mut warnings, "webp", &f, &|b| b.len())?;
                outputs.push(out(&s, *fmt, bytes, q, te, note));
            }
            Format::Lottie | Format::Dotlottie => {
                if lottie_done {
                    continue;
                }
                lottie_done = true;
                let want_json = s.formats.contains(&Format::Lottie);
                let want_zip = s.formats.contains(&Format::Dotlottie);
                let notes = std::sync::Mutex::new(Vec::new());
                let canvas = (stats.width, stats.height);
                // The pictures' own timeline when they hold more pixels than the canvas; `None` = the shared one.
                let sharper = |(w, h): (u32, u32)| -> Result<Option<Timeline>> {
                    if (w, h) == canvas {
                        return Ok(None);
                    }
                    // Frames that fill the canvas must fill the larger picture too: rounding its size could otherwise
                    // leave a see-through line at one edge.
                    let fit = if s.fit == Fit::Contain && fills(files, canvas) { Fit::Stretch } else { s.fit };
                    let hi = Settings { width: Some(w), height: Some(h), scale_pct: None, fit, ..s.clone() };
                    Ok(Some(prepare(files, &hi, &|_, _| {})?.0))
                };
                let encode = |t: &Timeline, q: u8, e: u8| {
                    let s2 = Settings { effort: e, ..s.clone() };
                    let o = lottie::build(&t.frames, &t.durations, canvas, &s2, want_json, want_zip, q)?;
                    *notes.lock().unwrap() = o.notes.clone();
                    let (pw, ph) = t.frames[0].dimensions();
                    let note = format!(
                        "{} layout, {} layers, {} image assets, pictures {pw}×{ph}",
                        o.layout, o.layers, o.assets
                    );
                    // Pack both outputs into one buffer for the size search: [len_json u64][json][zip]
                    let j = o.json.unwrap_or_default();
                    let z = o.dotlottie.unwrap_or_default();
                    let mut packed = (j.len() as u64).to_le_bytes().to_vec();
                    packed.extend(j);
                    packed.extend(z);
                    Ok((packed, Some(note)))
                };
                // Size target applies to the dotLottie when requested, else to the JSON.
                let measure = |b: &[u8]| {
                    let jl = u64::from_le_bytes(b[..8].try_into().unwrap()) as usize;
                    if want_zip {
                        b.len() - 8 - jl
                    } else {
                        jl
                    }
                };
                let mut size = lottie_picture_size(files, &s, canvas.0, canvas.1);
                let (packed, note, q) = loop {
                    let hi = sharper(size)?;
                    let t = hi.as_ref().unwrap_or(&tl);
                    let mut missed = Vec::new();
                    let r = with_target(&s, &mut missed, "lottie", &|q, e| encode(t, q, e), &measure)?;
                    // A size limit comes first: halve the picture detail until it fits, down to the export size.
                    if missed.is_empty() || size == canvas {
                        warnings.extend(missed);
                        break r;
                    }
                    size = ((size.0 / 2).max(canvas.0), (size.1 / 2).max(canvas.1));
                };
                let jl = u64::from_le_bytes(packed[..8].try_into().unwrap()) as usize;
                let (j, z) = (packed[8..8 + jl].to_vec(), packed[8 + jl..].to_vec());
                warnings.extend(notes.into_inner().unwrap());
                if want_json {
                    outputs.push(out(&s, Format::Lottie, j, q, te, note.clone()));
                }
                if want_zip {
                    outputs.push(out(&s, Format::Dotlottie, z, q, te, note));
                }
            }
        }
    }
    warnings.dedup();
    for o in &mut outputs {
        (o.width, o.height) = (stats.width, stats.height);
    }
    progress(1.0, "done");
    stats.total_ms = t0.elapsed().as_millis() as u64;
    Ok(Report { outputs, warnings, stats })
}

fn out(s: &Settings, format: Format, bytes: Vec<u8>, quality: u8, t: Instant, note: Option<String>) -> Output {
    Output {
        name: format!("{}.{}", s.name, format.ext()),
        format,
        mime: format.mime(),
        size: bytes.len(),
        quality,
        encode_ms: t.elapsed().as_millis() as u64,
        width: 0,
        height: 0,
        note,
        bytes,
    }
}
