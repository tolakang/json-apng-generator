//! Input decoding. Raster formats go through the `image` crate with allocation limits;
//! SVG goes through `resvg` and is rendered directly at the target canvas size.

use crate::{settings::Fit, Error, Result};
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
    let reader = image::ImageReader::new(std::io::Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|e| Error::Decode(name.into(), e.to_string()))?;
    let (w, h) = reader.into_dimensions().map_err(|e| Error::Decode(name.into(), e.to_string()))?;
    Ok((w, h))
}

/// Decode a raster input to RGBA8 (first frame for animated inputs).
pub fn decode_raster(name: &str, bytes: &[u8]) -> Result<RgbaImage> {
    let mut reader = image::ImageReader::new(std::io::Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|e| Error::Decode(name.into(), e.to_string()))?;
    if reader.format().is_none() {
        return Err(Error::Decode(name.into(), "unrecognised image format".into()));
    }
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
pub fn render_svg(bytes: &[u8], w: u32, h: u32, fit: Fit) -> Result<RgbaImage> {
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
