//! Resize + fit with `fast_image_resize` (Lanczos3, alpha-aware = premultiplied internally).

use crate::settings::Fit;
use fast_image_resize::{images::Image, FilterType, PixelType, ResizeAlg, ResizeOptions, Resizer};
use image::RgbaImage;

/// Compute the output canvas size from the first frame and the settings.
pub fn canvas_size(src: (u32, u32), width: Option<u32>, height: Option<u32>, scale_pct: Option<f32>) -> (u32, u32) {
    let (sw, sh) = (src.0.max(1) as f64, src.1.max(1) as f64);
    let (w, h) = match (width, height) {
        (Some(w), Some(h)) => (w as f64, h as f64),
        (Some(w), None) => (w as f64, (w as f64 * sh / sw).round()),
        (None, Some(h)) => ((h as f64 * sw / sh).round(), h as f64),
        (None, None) => {
            let s = scale_pct.unwrap_or(100.0) as f64 / 100.0;
            ((sw * s).round(), (sh * s).round())
        }
    };
    (w.clamp(1.0, 4096.0) as u32, h.clamp(1.0, 4096.0) as u32)
}

/// Place `src` on a `w`×`h` transparent canvas with the requested fit.
pub fn fit_into(src: &RgbaImage, w: u32, h: u32, fit: Fit) -> RgbaImage {
    if src.width() == w && src.height() == h {
        return src.clone();
    }
    let (sw, sh) = (src.width() as f64, src.height() as f64);
    let src_img =
        Image::from_vec_u8(src.width(), src.height(), src.as_raw().clone(), PixelType::U8x4).expect("valid buffer");
    let mut resizer = Resizer::new();
    let alg = ResizeAlg::Convolution(FilterType::Lanczos3);
    match fit {
        Fit::Stretch => {
            let mut dst = Image::new(w, h, PixelType::U8x4);
            let opts = ResizeOptions::new().resize_alg(alg).use_alpha(true);
            resizer.resize(&src_img, &mut dst, &opts).expect("resize");
            RgbaImage::from_raw(w, h, dst.into_vec()).expect("buffer")
        }
        Fit::Cover => {
            let s = (w as f64 / sw).max(h as f64 / sh);
            let (cw, ch) = (w as f64 / s, h as f64 / s);
            let opts =
                ResizeOptions::new().resize_alg(alg).use_alpha(true).crop((sw - cw) / 2.0, (sh - ch) / 2.0, cw, ch);
            let mut dst = Image::new(w, h, PixelType::U8x4);
            resizer.resize(&src_img, &mut dst, &opts).expect("resize");
            RgbaImage::from_raw(w, h, dst.into_vec()).expect("buffer")
        }
        Fit::Contain => {
            let s = (w as f64 / sw).min(h as f64 / sh);
            let iw = ((sw * s).round() as u32).clamp(1, w);
            let ih = ((sh * s).round() as u32).clamp(1, h);
            let mut dst = Image::new(iw, ih, PixelType::U8x4);
            let opts = ResizeOptions::new().resize_alg(alg).use_alpha(true);
            resizer.resize(&src_img, &mut dst, &opts).expect("resize");
            let inner = RgbaImage::from_raw(iw, ih, dst.into_vec()).expect("buffer");
            let mut canvas = RgbaImage::new(w, h);
            image::imageops::replace(&mut canvas, &inner, ((w - iw) / 2) as i64, ((h - ih) / 2) as i64);
            canvas
        }
    }
}

/// Alpha-composite onto a solid colour (result is fully opaque).
pub fn flatten(img: &mut RgbaImage, bg: [u8; 3]) {
    for p in img.pixels_mut() {
        let a = p.0[3] as u32;
        for (ch, b) in p.0.iter_mut().zip(bg) {
            *ch = ((*ch as u32 * a + b as u32 * (255 - a) + 127) / 255) as u8;
        }
        p.0[3] = 255;
    }
}

/// Zero the colour of fully transparent pixels so they compress (and diff) as one value.
pub fn clean_transparent(img: &mut RgbaImage) {
    for p in img.pixels_mut() {
        if p.0[3] == 0 {
            p.0 = [0, 0, 0, 0];
        }
    }
}
