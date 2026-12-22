//! Input decoding. Raster formats go through the `image` crate with allocation limits;
//! SVG goes through `resvg` and is rendered directly at the target canvas size.

use crate::{
    settings::{Fit, Place},
    Error, Result,
};
use image::RgbaImage;
use resvg::{tiny_skia, usvg};
use std::sync::{Arc, OnceLock};

/// Hard ceiling for a decoded input frame.
pub const MAX_INPUT_DIM: u32 = 8192;

pub fn is_svg(name: &str, bytes: &[u8]) -> bool {
    let lower = name.to_ascii_lowercase();
    if lower.ends_with(".svg") || lower.ends_with(".svgz") {
        return true;
    }
    let head = &bytes[..bytes.len().min(512)];
    let text = String::from_utf8_lossy(head);
    let t = text.trim_start_matches('\u{feff}').trim_start();
    (t.starts_with("<?xml") || t.starts_with("<svg") || t.starts_with("<!--")) && text.contains("<svg")
}

/// Intrinsic size of an input without fully decoding rasters where possible.
pub fn probe_size(name: &str, bytes: &[u8]) -> Result<(u32, u32)> {
    if is_svg(name, bytes) {
        let tree = parse_svg(bytes)?;
        let s = tree.size();
        return Ok((s.width().ceil().max(1.0) as u32, s.height().ceil().max(1.0) as u32));
    }
    let reader = reader_for(name, bytes)?;
    let (w, h) = reader.into_dimensions().map_err(|e| Error::Decode(name.into(), e.to_string()))?;
    Ok((w, h))
}

/// Decode every frame of an input: animated GIF, WebP and APNG give all frames (composited to
/// full canvases) with their delays in ms; everything else gives one frame with no delay.
pub fn decode_raster_frames(name: &str, bytes: &[u8]) -> Result<Vec<(RgbaImage, Option<f64>)>> {
    use image::AnimationDecoder;
    let err = |e: image::ImageError| Error::Decode(name.into(), e.to_string());
    let format = reader_for(name, bytes)?.format();
    let cursor = || std::io::Cursor::new(bytes);
    let frames: Option<Vec<image::Frame>> = match format {
        Some(image::ImageFormat::Gif) => Some(
            image::codecs::gif::GifDecoder::new(cursor()).map_err(err)?.into_frames().collect_frames().map_err(err)?,
        ),
        Some(image::ImageFormat::WebP) => {
            let d = image::codecs::webp::WebPDecoder::new(cursor()).map_err(err)?;
            if d.has_animation() {
                Some(d.into_frames().collect_frames().map_err(err)?)
            } else {
                None
            }
        }
        Some(image::ImageFormat::Png) => {
            let d = image::codecs::png::PngDecoder::new(cursor()).map_err(err)?;
            if d.is_apng().map_err(err)? {
                Some(d.apng().map_err(err)?.into_frames().collect_frames().map_err(err)?)
            } else {
                None
            }
        }
        _ => None,
    };
    match frames {
        Some(f) if f.len() > 1 => {
            let (w, h) = f[0].buffer().dimensions();
            if w > MAX_INPUT_DIM || h > MAX_INPUT_DIM || f.len() > crate::MAX_FRAMES {
                return Err(Error::Invalid(format!("{name}: animation too large")));
            }
            Ok(f.into_iter()
                .map(|fr| {
                    let (n, d) = fr.delay().numer_denom_ms();
                    (fr.into_buffer(), Some(n as f64 / d.max(1) as f64))
                })
                .collect())
        }
        _ => Ok(vec![(decode_raster(name, bytes)?, None)]),
    }
}

/// Image reader with the format sniffed from the bytes, falling back to the file extension for
/// formats without a magic number (TGA).
fn reader_for<'a>(name: &str, bytes: &'a [u8]) -> Result<image::ImageReader<std::io::Cursor<&'a [u8]>>> {
    let mut reader = image::ImageReader::new(std::io::Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|e| Error::Decode(name.into(), e.to_string()))?;
    if reader.format().is_none() {
        match image::ImageFormat::from_path(name) {
            Ok(f) => reader.set_format(f),
            Err(_) => return Err(Error::Decode(name.into(), "unrecognised image format".into())),
        }
    }
    Ok(reader)
}

/// Decode a raster input to RGBA8 (first frame for animated inputs).
pub fn decode_raster(name: &str, bytes: &[u8]) -> Result<RgbaImage> {
    let mut reader = reader_for(name, bytes)?;
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(MAX_INPUT_DIM);
    limits.max_image_height = Some(MAX_INPUT_DIM);
    limits.max_alloc = Some(512 * 1024 * 1024);
    reader.limits(limits);
    let img = reader.decode().map_err(|e| Error::Decode(name.into(), e.to_string()))?;
    Ok(img.to_rgba8())
}

fn font_resolver() -> &'static usvg::FontdbResolver {
    static FONTS: OnceLock<usvg::FontdbResolver> = OnceLock::new();
    FONTS.get_or_init(usvg::FontdbResolver::system)
}

/// Parse SVG with a locked-down resolver: only `data:` hrefs are honoured,
/// never local files or URLs.
pub fn parse_svg(bytes: &[u8]) -> Result<usvg::Tree> {
    let opt = usvg::Options { resources_dir: None, ..Default::default() };
    let resolvers = usvg::Resolvers {
        image_href: usvg::ImageHrefResolver {
            resolve_data: usvg::ImageHrefResolver::default_data_resolver(),
            resolve_string: Box::new(|_href: &str, _o: &usvg::Options, _r: &usvg::Resolvers| None),
        },
        font: font_resolver(),
    };
    usvg::Tree::from_data(bytes, &opt, &resolvers).map_err(|e| Error::Decode("svg".into(), e.to_string()))
}

/// Render an SVG straight into a `w`×`h` canvas using the requested fit (vector quality, no resampling).
pub fn render_svg(bytes: &[u8], w: u32, h: u32, fit: Fit, place: Place) -> Result<RgbaImage> {
    let tree = parse_svg(bytes)?;
    let size = tree.size();
    let (sw, sh) = (size.width(), size.height());
    let (cw, ch) = (w as f32, h as f32);
    let transform = match fit {
        Fit::Stretch => tiny_skia::Transform::from_scale(cw / sw, ch / sh),
        Fit::Contain | Fit::Cover => {
            let s = if fit == Fit::Contain { (cw / sw).min(ch / sh) } else { (cw / sw).max(ch / sh) };
            let tx = (cw - sw * s) / 2.0;
            let ty = (ch - sh * s) / 2.0;
            tiny_skia::Transform::from_row(s, 0.0, 0.0, s, tx, ty)
        }
    };
    // Move & scale: around the canvas centre, then moved by a fraction of the canvas.
    let transform = transform
        .post_translate(-cw / 2.0, -ch / 2.0)
        .post_scale(place.scale, place.scale)
        .post_rotate(place.rotate)
        .post_translate(cw / 2.0 + place.x * cw, ch / 2.0 + place.y * ch);
    let mut pixmap = tiny_skia::Pixmap::new(w, h).ok_or_else(|| Error::Invalid("bad canvas size".into()))?;
    resvg::render(&tree, transform, &mut pixmap.as_mut());
    // tiny-skia stores premultiplied RGBA; convert to straight alpha.
    let mut out = RgbaImage::new(w, h);
    for (dst, src) in out.pixels_mut().zip(pixmap.pixels()) {
        let c = src.demultiply();
        dst.0 = [c.red(), c.green(), c.blue(), c.alpha()];
    }
    Ok(out)
}

/// Shared, cheaply clonable input file.
#[derive(Clone)]
pub struct InputFile {
    pub name: String,
    pub bytes: Arc<Vec<u8>>,
}

impl InputFile {
    pub fn new(name: impl Into<String>, bytes: Vec<u8>) -> Self {
        InputFile { name: name.into(), bytes: Arc::new(bytes) }
    }
}
