//! Animated WebP via libwebp's WebPAnimEncoder (`webp-animation` crate, which exposes
//! `allow_mixed` and `minimize_size`; the `webp` crate's animation encoder does not).
//! Still WebP images (for Lottie assets) use the `webp` crate.

use crate::{Error, Result};
use image::RgbaImage;
use webp_animation::{AnimParams, Encoder, EncoderOptions, EncodingConfig, EncodingType, LossyEncodingConfig};

fn method_for(effort: u8) -> usize {
    match effort {
        1 => 2,
        2 => 4,
        _ => 6,
    }
}

/// Cumulative-rounded millisecond timestamps (no drift).
pub fn timestamps(durations: &[u32], fps: f32) -> Vec<i32> {
    let mut t = 0u32;
    let mut out = Vec::with_capacity(durations.len() + 1);
    out.push(0);
    for d in durations {
        t += d;
        out.push((t as f64 * 1000.0 / fps as f64).round() as i32);
    }
    out
}

pub fn encode_anim(
    frames: &[RgbaImage],
    durations: &[u32],
    fps: f32,
    loops: u32,
    quality: u8,
    effort: u8,
) -> Result<Vec<u8>> {
    let (w, h) = frames[0].dimensions();
    let lossless = quality >= 100;
    let config = if lossless {
        EncodingConfig { encoding_type: EncodingType::Lossless, quality: 100.0, method: method_for(effort) }
    } else {
        let mut lossy = LossyEncodingConfig::new_from_default_preset();
        lossy.alpha_quality = 100.min(quality as usize + 15);
        lossy.use_sharp_yuv = effort >= 3;
        EncodingConfig {
            encoding_type: EncodingType::Lossy(lossy),
            quality: quality as f32,
            method: method_for(effort),
        }
    };
    let opts = EncoderOptions {
        anim_params: AnimParams { loop_count: loops.min(i32::MAX as u32) as i32 },
        minimize_size: effort >= 3,
        // Let libwebp pick lossy or lossless per frame (roughly halves transparent sprites).
        allow_mixed: !lossless,
        kmin: 0,
        kmax: 0,
        encoding_config: Some(config),
        ..Default::default()
    };
    let enc_err = |e: webp_animation::Error| Error::Encode(format!("webp: {e:?}"));
    let mut enc = Encoder::new_with_options((w, h), opts).map_err(enc_err)?;
    let ts = timestamps(durations, fps);
    for (f, t) in frames.iter().zip(ts.iter()) {
        enc.add_frame(f.as_raw(), *t).map_err(enc_err)?;
    }
    let data = enc.finalize(*ts.last().unwrap()).map_err(enc_err)?;
    Ok(data.to_vec())
}

/// Single still WebP (lossless when `quality >= 100`).
pub fn encode_still(img: &RgbaImage, quality: u8, effort: u8) -> Result<Vec<u8>> {
    let mut cfg = webp::WebPConfig::new().map_err(|_| Error::Encode("webp config".into()))?;
    cfg.method = method_for(effort) as i32;
    if quality >= 100 {
        cfg.lossless = 1;
        cfg.quality = 100.0;
        cfg.exact = 0;
    } else {
        cfg.lossless = 0;
        cfg.quality = quality as f32;
        cfg.alpha_quality = (quality as i32 + 15).min(100);
    }
    let enc = webp::Encoder::from_rgba(img.as_raw(), img.width(), img.height());
    let mem = enc.encode_advanced(&cfg).map_err(|e| Error::Encode(format!("webp: {e:?}")))?;
    Ok(mem.to_vec())
}
