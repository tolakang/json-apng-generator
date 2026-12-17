//! Branding: the brand colour and replacement SVG icons an admin sets on the Branding page.
//!
//! Stored next to the user store (`<data dir>/branding/`): `branding.json` for the colours and
//! `icons/<name>.svg` for each replaced icon. Icons are only ever drawn as CSS masks (one colour,
//! never as markup), and every SVG is checked before it is saved, so an uploaded file cannot run code.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// Largest SVG accepted, in bytes. Icons are tiny; this leaves plenty of room.
pub const MAX_SVG: usize = 64 * 1024;
/// Largest app logo accepted, in bytes.
pub const MAX_LOGO: usize = 512 * 1024;
/// At most this many replaced icons (there are about 45 named icons in the app).
const MAX_ICONS: usize = 200;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Brand {
    /// Brand colour in light mode, `#rrggbb`. `None` = the built-in orange.
    pub accent: Option<String>,
    /// Brand colour in dark mode. `None` = worked out from `accent` (or the built-in one).
    pub accent_dark: Option<String>,
    /// Names of the icons that have a replacement.
    #[serde(default)]
    pub icons: Vec<String>,
    /// The app logo, when replaced: its file type (`svg`, `png` or `webp`), stored as `logo.<ext>`.
    #[serde(default)]
    pub logo: Option<String>,
    /// Goes up on every change, so browsers fetch replaced icons again.
    #[serde(default)]
    pub version: u64,
}

#[derive(Debug)]
pub enum BrandError {
    BadRequest(String),
    NotFound,
    Io(std::io::Error),
}

impl std::fmt::Display for BrandError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            BrandError::BadRequest(m) => f.write_str(m),
            BrandError::NotFound => f.write_str("no such icon"),
            BrandError::Io(e) => write!(f, "could not save branding: {e}"),
        }
    }
}

impl From<std::io::Error> for BrandError {
    fn from(e: std::io::Error) -> Self {
        BrandError::Io(e)
    }
}

pub struct Branding {
    dir: PathBuf,
    brand: Mutex<Brand>,
}

/// `#rgb` or `#rrggbb`, returned as lowercase `#rrggbb`.
pub fn parse_color(s: &str) -> Option<String> {
    let h = s.trim().strip_prefix('#')?;
    if !h.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    match h.len() {
        6 => Some(format!("#{}", h.to_ascii_lowercase())),
        3 => Some(format!("#{}", h.chars().flat_map(|c| [c, c]).collect::<String>().to_ascii_lowercase())),
        _ => None,
    }
}

/// Icon names are short lowercase words joined by dashes, e.g. `play-backwards`.
pub fn valid_name(name: &str) -> bool {
    (1..=40).contains(&name.len())
        && name.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        && !name.starts_with('-')
        && !name.ends_with('-')
}

/// Accept only a plain SVG drawing: no scripts, event handlers, links to other files, embedded HTML
/// or DTD tricks. The icon is shown as a mask anyway (which never runs code); this keeps the stored
/// file harmless even if someone opens its URL directly.
pub fn check_svg(bytes: &[u8]) -> Result<String, String> {
    if bytes.len() > MAX_SVG {
        return Err(format!("that SVG is {} KB; icons can be up to {} KB", bytes.len() / 1024, MAX_SVG / 1024));
    }
    let text = std::str::from_utf8(bytes).map_err(|_| "that file is not an SVG (not text)".to_string())?;
    let text = text.trim_start_matches('\u{feff}').trim();
    let lower = text.to_ascii_lowercase();
    let start = lower.find("<svg").ok_or_else(|| "that file is not an SVG (no <svg> element)".to_string())?;
    let head = &lower[..start];
    // Only an XML declaration and comments may come before <svg>.
    let head_ok = head.split("?>").all(|part| {
        let p = part.trim();
        p.is_empty() || p.starts_with("<?xml") || (p.starts_with("<!--") && p.ends_with("-->"))
    });
    if !head_ok || !lower.trim_end().ends_with("</svg>") {
        return Err("that file is not a plain SVG".into());
    }
    const BLOCKED: [&str; 12] = [
        "<script",
        "<foreignobject",
        "<iframe",
        "<embed",
        "<object",
        "<!doctype",
        "<!entity",
        "javascript:",
        "<use",
        "<image",
        "<a ",
        "@import",
    ];
    if let Some(b) = BLOCKED.iter().find(|b| lower.contains(*b)) {
        return Err(format!("SVG icons may not contain {}", b.trim()));
    }
    // Event handlers: on…= attributes (onload, onclick, …).
    let bytes_l = lower.as_bytes();
    for (i, w) in bytes_l.windows(3).enumerate() {
        if (w[0] == b' ' || w[0] == b'\n' || w[0] == b'\t' || w[0] == b'\r' || w[0] == b'/')
            && w[1] == b'o'
            && w[2] == b'n'
        {
            let rest = &bytes_l[i + 3..];
            let name_len = rest.iter().take_while(|c| c.is_ascii_alphabetic()).count();
            let after = &rest[name_len..];
            let eq = after.iter().find(|c| !c.is_ascii_whitespace());
            if name_len > 0 && eq == Some(&b'=') {
                return Err("SVG icons may not contain event handlers (on…= attributes)".into());
            }
        }
    }
    // href / xlink:href may only point inside the file (#id); url(...) likewise.
    for key in ["href", "url("] {
        let mut from = 0;
        while let Some(p) = lower[from..].find(key) {
            let at = from + p + key.len();
            let rest = lower[at..]
                .trim_start_matches(|c: char| c == '=' || c == '(' || c.is_whitespace() || c == '"' || c == '\'');
            if !rest.starts_with('#') {
                return Err("SVG icons may not link to other files".into());
            }
            from = at;
        }
    }
    Ok(text.to_string())
}

/// The file type of an uploaded logo: a plain SVG (checked like the icons), a PNG or a WebP.
pub fn logo_kind(bytes: &[u8]) -> Result<&'static str, String> {
    if bytes.len() > MAX_LOGO {
        return Err(format!("that logo is {} KB; logos can be up to {} KB", bytes.len() / 1024, MAX_LOGO / 1024));
    }
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Ok("png");
    }
    if bytes.len() > 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Ok("webp");
    }
    check_svg(bytes).map(|_| "svg").map_err(|e| {
        if e.starts_with("that file is not") {
            "the logo must be an SVG, PNG or WebP file".to_string()
        } else {
            e.replace("SVG icons", "SVG logos")
        }
    })
}

pub fn logo_mime(kind: &str) -> &'static str {
    match kind {
        "png" => "image/png",
        "webp" => "image/webp",
        _ => "image/svg+xml",
    }
}

impl Branding {
    pub fn open(data_dir: &Path) -> Branding {
        let dir = data_dir.join("branding");
        let brand = std::fs::read(dir.join("branding.json"))
            .ok()
            .and_then(|b| serde_json::from_slice::<Brand>(&b).ok())
            .unwrap_or_default();
        Branding { dir, brand: Mutex::new(brand) }
    }

    pub fn get(&self) -> Brand {
        self.brand.lock().unwrap().clone()
    }

    fn save(&self, b: &Brand) -> Result<(), BrandError> {
        std::fs::create_dir_all(&self.dir)?;
        let tmp = self.dir.join("branding.json.tmp");
        std::fs::write(&tmp, serde_json::to_vec_pretty(b).expect("serialize branding"))?;
        std::fs::rename(tmp, self.dir.join("branding.json"))?;
        Ok(())
    }

    /// Set (or clear, with `None`/empty) the two brand colours.
    pub fn set_colors(&self, accent: Option<&str>, accent_dark: Option<&str>) -> Result<Brand, BrandError> {
        let parse = |v: Option<&str>, what: &str| -> Result<Option<String>, BrandError> {
            match v.map(str::trim).filter(|s| !s.is_empty()) {
                None => Ok(None),
                Some(s) => parse_color(s)
                    .map(Some)
                    .ok_or_else(|| BrandError::BadRequest(format!("{what} must be a colour like #f0531c"))),
            }
        };
        let (a, d) = (parse(accent, "brand colour")?, parse(accent_dark, "dark-mode colour")?);
        let mut b = self.brand.lock().unwrap();
        let mut next = b.clone();
        next.accent = a;
        next.accent_dark = d;
        next.version += 1;
        self.save(&next)?;
        *b = next.clone();
        Ok(next)
    }

    pub fn icon(&self, name: &str) -> Option<Vec<u8>> {
        if !valid_name(name) || !self.brand.lock().unwrap().icons.iter().any(|n| n == name) {
            return None;
        }
        std::fs::read(self.dir.join("icons").join(format!("{name}.svg"))).ok()
    }

    pub fn set_icon(&self, name: &str, svg: &[u8]) -> Result<Brand, BrandError> {
        if !valid_name(name) {
            return Err(BrandError::BadRequest("icon names use a-z, 0-9 and dashes".into()));
        }
        let clean = check_svg(svg).map_err(BrandError::BadRequest)?;
        let mut b = self.brand.lock().unwrap();
        if !b.icons.iter().any(|n| n == name) && b.icons.len() >= MAX_ICONS {
            return Err(BrandError::BadRequest("too many replaced icons".into()));
        }
        let dir = self.dir.join("icons");
        std::fs::create_dir_all(&dir)?;
        let tmp = dir.join(format!("{name}.svg.tmp"));
        std::fs::write(&tmp, clean.as_bytes())?;
        std::fs::rename(&tmp, dir.join(format!("{name}.svg")))?;
        let mut next = b.clone();
        if !next.icons.iter().any(|n| n == name) {
            next.icons.push(name.to_string());
            next.icons.sort();
        }
        next.version += 1;
        self.save(&next)?;
        *b = next.clone();
        Ok(next)
    }

    pub fn reset_icon(&self, name: &str) -> Result<Brand, BrandError> {
        let mut b = self.brand.lock().unwrap();
        if !valid_name(name) || !b.icons.iter().any(|n| n == name) {
            return Err(BrandError::NotFound);
        }
        let _ = std::fs::remove_file(self.dir.join("icons").join(format!("{name}.svg")));
        let mut next = b.clone();
        next.icons.retain(|n| n != name);
        next.version += 1;
        self.save(&next)?;
        *b = next.clone();
        Ok(next)
    }

    /// The stored logo and its file type, if one was uploaded.
    pub fn logo(&self) -> Option<(&'static str, Vec<u8>)> {
        let kind = self.brand.lock().unwrap().logo.clone()?;
        let kind = ["svg", "png", "webp"].into_iter().find(|k| *k == kind)?;
        std::fs::read(self.dir.join(format!("logo.{kind}"))).ok().map(|b| (kind, b))
    }

    pub fn set_logo(&self, bytes: &[u8]) -> Result<Brand, BrandError> {
        let kind = logo_kind(bytes).map_err(BrandError::BadRequest)?;
        let mut b = self.brand.lock().unwrap();
        std::fs::create_dir_all(&self.dir)?;
        let tmp = self.dir.join(format!("logo.{kind}.tmp"));
        std::fs::write(&tmp, bytes)?;
        std::fs::rename(&tmp, self.dir.join(format!("logo.{kind}")))?;
        for other in ["svg", "png", "webp"].iter().filter(|k| **k != kind) {
            let _ = std::fs::remove_file(self.dir.join(format!("logo.{other}")));
        }
        let mut next = b.clone();
        next.logo = Some(kind.to_string());
        next.version += 1;
        self.save(&next)?;
        *b = next.clone();
        Ok(next)
    }

    pub fn reset_logo(&self) -> Result<Brand, BrandError> {
        let mut b = self.brand.lock().unwrap();
        if b.logo.is_none() {
            return Err(BrandError::NotFound);
        }
        for k in ["svg", "png", "webp"] {
            let _ = std::fs::remove_file(self.dir.join(format!("logo.{k}")));
        }
        let mut next = b.clone();
        next.logo = None;
        next.version += 1;
        self.save(&next)?;
        *b = next.clone();
        Ok(next)
    }

    /// Back to the built-in colours, icons and logo.
    pub fn reset_all(&self) -> Result<Brand, BrandError> {
        let mut b = self.brand.lock().unwrap();
        for n in &b.icons {
            let _ = std::fs::remove_file(self.dir.join("icons").join(format!("{n}.svg")));
        }
        for k in ["svg", "png", "webp"] {
            let _ = std::fs::remove_file(self.dir.join(format!("logo.{k}")));
        }
        let next = Brand { version: b.version + 1, ..Brand::default() };
        self.save(&next)?;
        *b = next.clone();
        Ok(next)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const OK: &str = r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><defs><clipPath id="c"><rect width="24" height="24"/></clipPath></defs><path clip-path="url(#c)" d="M4 4h16v16H4z"/></svg>"##;

    #[test]
    fn colours() {
        assert_eq!(parse_color("#F0531C").as_deref(), Some("#f0531c"));
        assert_eq!(parse_color("#abc").as_deref(), Some("#aabbcc"));
        assert_eq!(parse_color("red"), None);
        assert_eq!(parse_color("#12345"), None);
        assert_eq!(parse_color("#12345g"), None);
    }

    #[test]
    fn logo_types() {
        assert_eq!(logo_kind(OK.as_bytes()), Ok("svg"));
        assert_eq!(logo_kind(b"\x89PNG\r\n\x1a\nrest"), Ok("png"));
        assert_eq!(logo_kind(b"RIFF\0\0\0\0WEBPVP8 "), Ok("webp"));
        assert!(logo_kind(b"GIF89a").is_err());
        assert!(logo_kind(br#"<svg onload="x()"></svg>"#).is_err());
        assert!(logo_kind(&vec![0u8; MAX_LOGO + 1]).is_err());
    }

    #[test]
    fn names() {
        assert!(valid_name("play-backwards"));
        assert!(!valid_name("../etc"));
        assert!(!valid_name("Play"));
        assert!(!valid_name("-x"));
        assert!(!valid_name(""));
    }

    #[test]
    fn plain_svg_passes() {
        assert!(check_svg(OK.as_bytes()).is_ok());
        let with_head = format!("<?xml version=\"1.0\"?>\n<!-- by me -->\n{OK}\n");
        assert!(check_svg(with_head.as_bytes()).is_ok());
    }

    #[test]
    fn dangerous_svg_is_refused() {
        for bad in [
            r#"<svg><script>alert(1)</script></svg>"#,
            r#"<svg onload="alert(1)"><path d="M0 0"/></svg>"#,
            r#"<svg><path d="M0 0" ONCLICK = "x()"/></svg>"#,
            r#"<svg><foreignObject><div/></foreignObject></svg>"#,
            r#"<svg><a href="javascript:alert(1)"><path/></a></svg>"#,
            r#"<svg><image href="https://evil.example/x.png"/></svg>"#,
            r#"<svg><use href="https://evil.example/s.svg#a"/></svg>"#,
            r#"<svg><path style="fill:url(https://evil.example/x)"/></svg>"#,
            r#"<!DOCTYPE svg [<!ENTITY x "y">]><svg></svg>"#,
            r#"<html><svg></svg></html>"#,
            r#"not an svg"#,
        ] {
            assert!(check_svg(bad.as_bytes()).is_err(), "should refuse: {bad}");
        }
        assert!(check_svg(&vec![b' '; MAX_SVG + 1]).is_err());
    }

    #[test]
    fn store_round_trip() {
        let dir = std::env::temp_dir().join(format!("janimate-brand-{}", std::process::id()));
        let b = Branding::open(&dir);
        assert!(b.set_colors(Some("#123456"), None).is_ok());
        assert!(b.set_colors(Some("blue"), None).is_err());
        b.set_icon("play", OK.as_bytes()).unwrap();
        assert!(b.icon("play").is_some());
        assert!(b.icon("../play").is_none());
        // a fresh open reads the same thing back
        let again = Branding::open(&dir);
        assert_eq!(again.get().accent.as_deref(), Some("#123456"));
        assert_eq!(again.get().icons, vec!["play".to_string()]);
        b.reset_icon("play").unwrap();
        assert!(b.icon("play").is_none());
        b.reset_all().unwrap();
        assert!(b.get().accent.is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
