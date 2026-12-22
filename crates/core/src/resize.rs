//! Resize + fit with `fast_image_resize` (Lanczos3, alpha-aware = premultiplied internally).

use crate::settings::{Fit, Place};
use fast_image_resize::{images::Image, FilterType, PixelType, ResizeAlg, ResizeOptions, Resizer};
use image::RgbaImage;

/// Compute the output canvas size from the first frame and the settings.
pub fn canvas_size(src: (u32, u32), width: Option<u32>, height: Option<u32>, scale_pct: Option<f32>) -> (u32, u32) {
    let (w, h) = wanted_size(src, width, height, scale_pct);
    limit_size(w, h)
}

/// The size asked for, before the [`MAX_SIDE`] limit. Other export scales are taken from this one, so @1x of
/// an over-limit @3x source is still a true third.
pub fn wanted_size(src: (u32, u32), width: Option<u32>, height: Option<u32>, scale_pct: Option<f32>) -> (f64, f64) {
    let (sw, sh) = (src.0.max(1) as f64, src.1.max(1) as f64);
    match (width, height) {
        (Some(w), Some(h)) => (w as f64, h as f64),
        (Some(w), None) => (w as f64, (w as f64 * sh / sw).round()),
        (None, Some(h)) => ((h as f64 * sw / sh).round(), h as f64),
        (None, None) => {
            let s = scale_pct.unwrap_or(100.0) as f64 / 100.0;
            ((sw * s).round(), (sh * s).round())
        }
    }
}

/// Longest side of any output.
pub const MAX_SIDE: f64 = 4096.0;

/// Shrink a size to [`MAX_SIDE`] keeping its proportions (clamping each side on its own would change the shape).
pub fn limit_size(w: f64, h: f64) -> (u32, u32) {
    let k = (MAX_SIDE / w.max(h)).min(1.0);
    let side = |v: f64| (v * k).round().clamp(1.0, MAX_SIDE) as u32;
    (side(w), side(h))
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

/// Like [`fit_into`], then scaled around the canvas centre and moved by `place`. Parts pushed outside the
/// canvas are cropped; only the visible part of the source is resampled, so big zooms stay cheap.
pub fn place_into(src: &RgbaImage, w: u32, h: u32, fit: Fit, place: Place) -> RgbaImage {
    if place.is_identity() {
        return fit_into(src, w, h, fit);
    }
    let (sw, sh) = (src.width() as f64, src.height() as f64);
    let (cw, ch) = (w as f64, h as f64);
    let (rw, rh) = match fit {
        Fit::Stretch => (cw, ch),
        Fit::Contain | Fit::Cover => {
            let s = if fit == Fit::Contain { (cw / sw).min(ch / sh) } else { (cw / sw).max(ch / sh) };
            (sw * s, sh * s)
        }
    };
    let k = place.scale as f64;
    let (rw, rh) = (rw * k, rh * k);
    if place.rotate.abs() >= 1e-3 {
        return rotated(src, w, h, rw, rh, place);
    }
    let (rx, ry) = (cw / 2.0 + place.x as f64 * cw - rw / 2.0, ch / 2.0 + place.y as f64 * ch - rh / 2.0);
    let mut canvas = RgbaImage::new(w, h);
    let (x0, y0) = (rx.max(0.0).round(), ry.max(0.0).round());
    let (x1, y1) = ((rx + rw).min(cw).round(), (ry + rh).min(ch).round());
    if x1 - x0 < 1.0 || y1 - y0 < 1.0 {
        return canvas; // moved fully off the canvas
    }
    let (dw, dh) = ((x1 - x0) as u32, (y1 - y0) as u32);
    let cx = ((x0 - rx) / rw * sw).clamp(0.0, sw);
    let cy = ((y0 - ry) / rh * sh).clamp(0.0, sh);
    let cwid = ((x1 - x0) / rw * sw).clamp(f64::MIN_POSITIVE, sw - cx);
    let chei = ((y1 - y0) / rh * sh).clamp(f64::MIN_POSITIVE, sh - cy);
    let src_img =
        Image::from_vec_u8(src.width(), src.height(), src.as_raw().clone(), PixelType::U8x4).expect("valid buffer");
    let mut dst = Image::new(dw, dh, PixelType::U8x4);
    let opts = ResizeOptions::new()
        .resize_alg(ResizeAlg::Convolution(FilterType::Lanczos3))
        .use_alpha(true)
        .crop(cx, cy, cwid, chei);
    Resizer::new().resize(&src_img, &mut dst, &opts).expect("resize");
    let inner = RgbaImage::from_raw(dw, dh, dst.into_vec()).expect("buffer");
    image::imageops::replace(&mut canvas, &inner, x0 as i64, y0 as i64);
    canvas
}

/// The rotated case of [`place_into`]: the picture (already `rw`×`rh` on the canvas) is resampled once with
/// Lanczos to about that size, then every canvas pixel is mapped back through the rotation and sampled
/// bilinearly (premultiplied, transparent outside), which also smooths the rotated edges.
fn rotated(src: &RgbaImage, w: u32, h: u32, rw: f64, rh: f64, place: Place) -> RgbaImage {
    use rayon::prelude::*;
    let (cw, ch) = (w as f64, h as f64);
    let (cx, cy) = (cw / 2.0 + place.x as f64 * cw, ch / 2.0 + place.y as f64 * ch);
    // Pre-resize so the bilinear step never shrinks by much (that would alias); skip it for huge zooms.
    let (tw, th) = ((rw.round() as u32).max(1), (rh.round() as u32).max(1));
    let small_enough = (tw as u64 * th as u64) <= 4 * (w as u64 * h as u64).max(1 << 20);
    let pre = if (tw, th) != src.dimensions() && small_enough {
        let src_img =
            Image::from_vec_u8(src.width(), src.height(), src.as_raw().clone(), PixelType::U8x4).expect("valid buffer");
        let mut dst = Image::new(tw, th, PixelType::U8x4);
        let opts = ResizeOptions::new().resize_alg(ResizeAlg::Convolution(FilterType::Lanczos3)).use_alpha(true);
        Resizer::new().resize(&src_img, &mut dst, &opts).expect("resize");
        RgbaImage::from_raw(tw, th, dst.into_vec()).expect("buffer")
    } else {
        src.clone()
    };
    let (pw, ph) = (pre.width() as i64, pre.height() as i64);
    let (sx, sy) = (pw as f64 / rw, ph as f64 / rh);
    let (sin, cos) = (place.rotate as f64).to_radians().sin_cos();
    let px = |x: i64, y: i64| -> [f64; 4] {
        if x < 0 || y < 0 || x >= pw || y >= ph {
            return [0.0; 4];
        }
        let p = pre.get_pixel(x as u32, y as u32).0;
        let a = p[3] as f64 / 255.0;
        [p[0] as f64 * a, p[1] as f64 * a, p[2] as f64 * a, p[3] as f64]
    };
    let mut out = RgbaImage::new(w, h);
    out.par_chunks_mut(w as usize * 4).enumerate().for_each(|(y, row)| {
        for x in 0..w as usize {
            let (dx, dy) = (x as f64 + 0.5 - cx, y as f64 + 0.5 - cy);
            // inverse rotation (a positive angle turns clockwise on screen, y points down)
            let (lx, ly) = (dx * cos + dy * sin, -dx * sin + dy * cos);
            let (u, v) = ((lx + rw / 2.0) * sx - 0.5, (ly + rh / 2.0) * sy - 0.5);
            if u < -1.0 || v < -1.0 || u > pw as f64 || v > ph as f64 {
                continue;
            }
            let (x0, y0) = (u.floor() as i64, v.floor() as i64);
            let (fx, fy) = (u - x0 as f64, v - y0 as f64);
            let (a, b, c, d) = (px(x0, y0), px(x0 + 1, y0), px(x0, y0 + 1), px(x0 + 1, y0 + 1));
            let acc: [f64; 4] = std::array::from_fn(|i| {
                (a[i] * (1.0 - fx) + b[i] * fx) * (1.0 - fy) + (c[i] * (1.0 - fx) + d[i] * fx) * fy
            });
            let alpha = acc[3];
            if alpha < 0.5 {
                continue;
            }
            let un = |v: f64| (v * 255.0 / alpha).round().clamp(0.0, 255.0) as u8;
            row[x * 4..x * 4 + 4].copy_from_slice(&[
                un(acc[0]),
                un(acc[1]),
                un(acc[2]),
                alpha.round().clamp(0.0, 255.0) as u8,
            ]);
        }
    });
    out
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
