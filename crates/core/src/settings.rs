//! Job settings (serde). Every field has a default so partial JSON is accepted.

use crate::Cancel;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Format {
    Apng,
    Lottie,
    #[serde(alias = "lottie_zip", alias = "dotlottie_v2")]
    Dotlottie,
    Webp,
}

impl Format {
    pub fn ext(self) -> &'static str {
        match self {
            Format::Apng => "png",
            Format::Lottie => "json",
            Format::Dotlottie => "lottie",
            Format::Webp => "webp",
        }
    }
    pub fn mime(self) -> &'static str {
        match self {
            Format::Apng => "image/apng",
            Format::Lottie => "application/json",
            Format::Dotlottie => "application/zip+dotlottie",
            Format::Webp => "image/webp",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Fit {
    #[default]
    Contain,
    Cover,
    Stretch,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Dither {
    None,
    #[default]
    Ordered,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LottieImage {
    #[default]
    Auto,
    Png,
    Jpeg,
    Webp,
}

/// Manual placement set in the preview: the fitted picture is scaled around the canvas centre, then moved.
/// `x`/`y` are fractions of the canvas width/height, so the same placement works at every export size.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Place {
    pub scale: f32,
    pub x: f32,
    pub y: f32,
    /// Clockwise, in degrees (-180..=180), around the picture's centre.
    pub rotate: f32,
}

impl Default for Place {
    fn default() -> Self {
        Place { scale: 1.0, x: 0.0, y: 0.0, rotate: 0.0 }
    }
}

impl Place {
    pub fn is_identity(&self) -> bool {
        (self.scale - 1.0).abs() < 1e-4 && self.x.abs() < 1e-5 && self.y.abs() < 1e-5 && self.rotate.abs() < 1e-3
    }

    fn normalized(self) -> Place {
        let fin = |v: f32, d: f32| if v.is_finite() { v } else { d };
        let r = fin(self.rotate, 0.0).rem_euclid(360.0);
        Place {
            scale: fin(self.scale, 1.0).clamp(0.05, 20.0),
            x: fin(self.x, 0.0).clamp(-2.0, 2.0),
            y: fin(self.y, 0.0).clamp(-2.0, 2.0),
            rotate: if r > 180.0 { r - 360.0 } else { r },
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    /// Stops this export from another thread. Not part of the saved settings.
    #[serde(skip)]
    pub cancel: Cancel,
    /// Base file name for outputs (sanitised).
    pub name: String,
    /// Frames per second, 0.1 ..= 240.
    pub fps: f32,
    /// 0 = loop forever.
    pub loop_count: u32,
    /// 1..=100, 100 = lossless.
    pub quality: u8,
    /// 1 = fast, 2 = balanced, 3 = max (Zopfli, slow).
    pub effort: u8,
    pub formats: Vec<Format>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub scale_pct: Option<f32>,
    pub fit: Fit,
    /// Flatten onto this colour (`#rrggbb`). `None` keeps transparency.
    pub background: Option<String>,
    /// Upper bound for the lossy palette (2..=256).
    pub max_colors: Option<u16>,
    pub dither: Dither,
    /// Inter-frame delta encoding (changed rectangles / Lottie patches).
    pub delta: bool,
    /// Merge identical frames and reuse identical assets.
    pub dedupe: bool,
    pub reverse: bool,
    pub pingpong: bool,
    /// Per-output size target in KiB. Quality is searched downwards to meet it.
    pub target_kb: Option<u32>,
    pub lottie_image: LottieImage,
    /// Pixels stored per canvas pixel in the pictures inside a Lottie, so they stay sharp on phone screens and
    /// when enlarged. 0 = automatic (3, or 4 when lossless, while a picture stays within 1024 px); 1 = the export
    /// size; a large number = all the detail the source has. Never more than the source has.
    pub lottie_detail: f32,
    /// Extra export sizes as multipliers of the main size (e.g. `[0.667, 0.333]` for @2x and @1x
    /// from a @3x source). Every format is produced at each size; files get `@{n}x` (with `base_density`)
    /// or a `-{w}x{h}` suffix.
    /// Empty = main size only. At most 8, each 0.001..=4.
    pub sizes: Vec<f32>,
    /// Screen density of the main size (1 = @1x, 3 = @3x …). When set together with `sizes`, files are
    /// named `name@2x.png` etc. instead of `name-750x1624.png`, which is what app developers expect.
    pub base_density: Option<f32>,
    /// Leave the main size out and export only `sizes`. Ignored when `sizes` is empty.
    pub skip_main: bool,
    /// Scale and position from the preview's Move & scale tool. Default: as fitted, centred.
    pub place: Place,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            cancel: Cancel::default(),
            name: "animation".into(),
            fps: 24.0,
            loop_count: 0,
            quality: 80,
            effort: 2,
            formats: vec![Format::Apng, Format::Webp, Format::Dotlottie],
            width: None,
            height: None,
            scale_pct: None,
            fit: Fit::Contain,
            background: None,
            max_colors: None,
            dither: Dither::Ordered,
            delta: true,
            dedupe: true,
            reverse: false,
            pingpong: false,
            target_kb: None,
            lottie_image: LottieImage::Auto,
            lottie_detail: 0.0,
            sizes: Vec::new(),
            base_density: None,
            skip_main: false,
            place: Place::default(),
        }
    }
}

impl Settings {
    /// Named presets shared by the CLI and the web UI.
    pub fn preset(name: &str) -> Option<Settings> {
        let base = Settings::default();
        Some(match name.to_ascii_lowercase().replace([' ', '_'], "-").as_str() {
            "mobile-tiny" | "tiny" => Settings { quality: 55, effort: 3, max_colors: Some(96), ..base },
            "balanced" => Settings { quality: 80, effort: 2, ..base },
            "high" | "high-quality" => Settings { quality: 92, effort: 3, ..base },
            "lossless" => Settings { quality: 100, effort: 3, ..base },
            _ => return None,
        })
    }

    pub fn is_lossless(&self) -> bool {
        self.quality >= 100
    }

    /// Clamp everything into a safe range and sanitise the name.
    pub fn normalized(mut self) -> Settings {
        self.fps = if self.fps.is_finite() { self.fps.clamp(0.1, 240.0) } else { 24.0 };
        self.quality = self.quality.clamp(1, 100);
        self.effort = self.effort.clamp(1, 3);
        self.max_colors = self.max_colors.map(|c| c.clamp(2, 256));
        self.scale_pct = self.scale_pct.filter(|s| s.is_finite() && *s > 0.0).map(|s| s.min(400.0));
        self.width = self.width.filter(|w| *w > 0).map(|w| w.min(4096));
        self.height = self.height.filter(|h| *h > 0).map(|h| h.min(4096));
        self.target_kb = self.target_kb.filter(|t| *t > 0);
        self.place = self.place.normalized();
        self.lottie_detail = if self.lottie_detail >= 1.0 { self.lottie_detail.min(64.0) } else { 0.0 };
        if self.formats.is_empty() {
            self.formats = vec![Format::Apng];
        }
        self.formats.dedup();
        let mut sizes: Vec<f32> =
            self.sizes.iter().copied().filter(|f| f.is_finite() && *f > 0.0).map(|f| f.clamp(0.001, 4.0)).collect();
        sizes.sort_by(|a, b| b.total_cmp(a));
        sizes.dedup_by(|a, b| (*a - *b).abs() < 1e-4);
        sizes.retain(|f| (*f - 1.0).abs() >= 1e-4);
        sizes.truncate(8);
        self.sizes = sizes;
        self.base_density = self.base_density.filter(|d| d.is_finite() && *d > 0.0).map(|d| d.clamp(0.25, 8.0));
        let clean: String = self
            .name
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
            .take(64)
            .collect();
        self.name = if clean.trim_matches('_').is_empty() { "animation".into() } else { clean };
        self
    }

    pub fn background_rgb(&self) -> Option<[u8; 3]> {
        parse_hex_color(self.background.as_deref()?)
    }
}

pub fn parse_hex_color(s: &str) -> Option<[u8; 3]> {
    let s = s.trim().trim_start_matches('#');
    let full = match s.len() {
        3 => s.chars().flat_map(|c| [c, c]).collect::<String>(),
        6 => s.to_string(),
        _ => return None,
    };
    let v = u32::from_str_radix(&full, 16).ok()?;
    Some([(v >> 16) as u8, (v >> 8) as u8, v as u8])
}

/// Quality (1..=99) to lossy palette size. Quadratic so the top of the slider stays fine-grained.
pub fn quality_to_colors(q: u8) -> usize {
    let t = q.min(99) as f32 / 100.0;
    (16.0 + t * t * 240.0).round().clamp(16.0, 256.0) as usize
}

/// Quality to the per-channel tolerance used by the "unchanged pixel" test.
pub fn quality_to_tolerance(q: u8) -> u8 {
    if q >= 100 {
        0
    } else {
        ((100 - q as u32) * 24 / 100).clamp(1, 24) as u8
    }
}
