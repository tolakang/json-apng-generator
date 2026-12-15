//! Saved projects: a card's frames and settings kept on disk so they can be reopened later.
//!
//! Only available when the server has a data folder (`FRAMECRAFT_DATA_DIR`). Layout:
//! `<data>/projects/<owner>/<id>/project.json` + `<data>/projects/<owner>/<id>/frames/<n>.<ext>`.
//! `owner` is the signed-in user's id, or `shared` for token/open access. Ids are server-made 32-hex
//! strings and are validated before they touch a path, so a request can never leave its owner's folder.
//! Generated files are never saved here: they stay temporary and expire with their job.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

/// Allowed frame extensions (same list the UI accepts). Anything else is stored as `.bin` and refused on load.
const EXTS: &[&str] = &[
    "png", "jpg", "jpeg", "gif", "webp", "bmp", "tif", "tiff", "ico", "tga", "qoi", "pnm", "ppm", "pgm", "pbm", "pam",
    "svg",
];
pub const MAX_PROJECTS: usize = 200;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FrameMeta {
    pub name: String,
    pub file: String,
    pub size: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Project {
    pub id: String,
    pub name: String,
    /// The UI's settings object, stored as given (it is re-validated by `Settings::normalized` on every render).
    pub settings: serde_json::Value,
    pub frames: Vec<FrameMeta>,
    pub bytes: u64,
    pub created: u64,
    pub updated: u64,
}

#[derive(Debug)]
pub enum ProjectError {
    NotFound,
    BadRequest(String),
    Quota(String),
    Io(String),
}

impl std::fmt::Display for ProjectError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ProjectError::NotFound => f.write_str("project not found"),
            ProjectError::BadRequest(m) | ProjectError::Quota(m) | ProjectError::Io(m) => f.write_str(m),
        }
    }
}

fn io(e: std::io::Error) -> ProjectError {
    ProjectError::Io(format!("storage error: {e}"))
}

pub fn valid_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

fn valid_owner(owner: &str) -> bool {
    owner == "shared" || valid_id(owner)
}

pub fn mime_for(file: &str) -> &'static str {
    match file.rsplit('.').next().unwrap_or("") {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "tif" | "tiff" => "image/tiff",
        "ico" => "image/x-icon",
        "svg" => "image/svg+xml",
        _ => "application/octet-stream",
    }
}

fn ext_of(name: &str) -> String {
    let ext = name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default();
    if EXTS.contains(&ext.as_str()) {
        ext
    } else {
        "bin".into()
    }
}

/// Keep display names printable and short; they are only ever shown, never used as paths.
fn clean_name(name: &str, max: usize) -> String {
    let n: String = name.chars().filter(|c| !c.is_control()).take(max).collect();
    if n.trim().is_empty() {
        "untitled".into()
    } else {
        n.trim().to_string()
    }
}

pub struct Store {
    root: PathBuf,
    quota_bytes: u64,
}

impl Store {
    pub fn new(data_dir: &Path, quota_mb: u64) -> Store {
        Store { root: data_dir.join("projects"), quota_bytes: quota_mb.saturating_mul(1024 * 1024) }
    }

    fn owner_dir(&self, owner: &str) -> Result<PathBuf, ProjectError> {
        if !valid_owner(owner) {
            return Err(ProjectError::BadRequest("bad owner".into()));
        }
        Ok(self.root.join(owner))
    }

    fn dir(&self, owner: &str, id: &str) -> Result<PathBuf, ProjectError> {
        if !valid_id(id) {
            return Err(ProjectError::NotFound);
        }
        Ok(self.owner_dir(owner)?.join(id))
    }

    pub fn list(&self, owner: &str) -> Result<Vec<Project>, ProjectError> {
        let dir = self.owner_dir(owner)?;
        let mut out = Vec::new();
        let rd = match std::fs::read_dir(&dir) {
            Ok(rd) => rd,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(out),
            Err(e) => return Err(io(e)),
        };
        for entry in rd.flatten() {
            let id = entry.file_name().to_string_lossy().into_owned();
            if let Ok(p) = self.get(owner, &id) {
                out.push(p);
            }
        }
        out.sort_by_key(|p| std::cmp::Reverse(p.updated));
        Ok(out)
    }

    pub fn get(&self, owner: &str, id: &str) -> Result<Project, ProjectError> {
        let path = self.dir(owner, id)?.join("project.json");
        let bytes = std::fs::read(path).map_err(|_| ProjectError::NotFound)?;
        serde_json::from_slice(&bytes).map_err(|e| ProjectError::Io(format!("project file is damaged: {e}")))
    }

    pub fn frame(&self, owner: &str, id: &str, n: usize) -> Result<(Vec<u8>, &'static str, String), ProjectError> {
        let p = self.get(owner, id)?;
        let f = p.frames.get(n).ok_or(ProjectError::NotFound)?;
        // qoi/tga/pnm have no browser type: they come back as bytes, which is all the UI needs to re-upload them.
        let mime = mime_for(&f.file);
        let bytes = std::fs::read(self.dir(owner, id)?.join("frames").join(&f.file)).map_err(io)?;
        Ok((bytes, mime, f.name.clone()))
    }

    fn used(&self, owner: &str, except: Option<&str>) -> Result<(u64, usize), ProjectError> {
        let all = self.list(owner)?;
        let n = all.iter().filter(|p| Some(p.id.as_str()) != except).count();
        let bytes = all.iter().filter(|p| Some(p.id.as_str()) != except).map(|p| p.bytes).sum();
        Ok((bytes, n))
    }

    /// Create (id = None) or replace a project. Frames are written to a new folder first and swapped in, so a
    /// failed save never leaves a half-written project behind.
    pub fn save(
        &self,
        owner: &str,
        id: Option<&str>,
        name: &str,
        settings: serde_json::Value,
        frames: Vec<(String, Vec<u8>)>,
    ) -> Result<Project, ProjectError> {
        if frames.is_empty() {
            return Err(ProjectError::BadRequest("a project needs at least one frame".into()));
        }
        let existing = match id {
            Some(id) => Some(self.get(owner, id)?),
            None => None,
        };
        let total: u64 = frames.iter().map(|(_, b)| b.len() as u64).sum();
        let (used, count) = self.used(owner, id)?;
        if existing.is_none() && count >= MAX_PROJECTS {
            return Err(ProjectError::Quota(format!("you can keep up to {MAX_PROJECTS} projects; delete some first")));
        }
        if used + total > self.quota_bytes {
            return Err(ProjectError::Quota(format!(
                "not enough space: saved projects may use {} MB per person (FRAMECRAFT_PROJECT_QUOTA_MB)",
                self.quota_bytes / 1024 / 1024
            )));
        }
        let id = existing.as_ref().map(|p| p.id.clone()).unwrap_or_else(|| uuid::Uuid::new_v4().simple().to_string());
        let dir = self.dir(owner, &id)?;
        let tmp = self.owner_dir(owner)?.join(format!(".tmp-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(tmp.join("frames")).map_err(io)?;
        let write = || -> Result<Project, ProjectError> {
            let mut metas = Vec::with_capacity(frames.len());
            for (i, (fname, bytes)) in frames.iter().enumerate() {
                let file = format!("{i:05}.{}", ext_of(fname));
                std::fs::write(tmp.join("frames").join(&file), bytes).map_err(io)?;
                metas.push(FrameMeta { name: clean_name(fname, 200), file, size: bytes.len() as u64 });
            }
            let now = crate::accounts::now();
            let p = Project {
                id: id.clone(),
                name: clean_name(name, 64),
                settings,
                frames: metas,
                bytes: total,
                created: existing.as_ref().map(|p| p.created).unwrap_or(now),
                updated: now,
            };
            let json = serde_json::to_vec_pretty(&p).map_err(|e| ProjectError::Io(e.to_string()))?;
            std::fs::write(tmp.join("project.json"), json).map_err(io)?;
            Ok(p)
        };
        let p = match write() {
            Ok(p) => p,
            Err(e) => {
                let _ = std::fs::remove_dir_all(&tmp);
                return Err(e);
            }
        };
        if dir.exists() {
            std::fs::remove_dir_all(&dir).map_err(io)?;
        }
        std::fs::rename(&tmp, &dir).map_err(io)?;
        Ok(p)
    }

    pub fn delete(&self, owner: &str, id: &str) -> Result<(), ProjectError> {
        let dir = self.dir(owner, id)?;
        if !dir.join("project.json").exists() {
            return Err(ProjectError::NotFound);
        }
        std::fs::remove_dir_all(dir).map_err(io)
    }

    /// Remove everything a deleted user saved.
    pub fn delete_owner(&self, owner: &str) {
        if let Ok(dir) = self.owner_dir(owner) {
            let _ = std::fs::remove_dir_all(dir);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_and_extensions_are_safe() {
        assert!(valid_id("0123456789abcdef0123456789abcdef"));
        assert!(!valid_id("../../etc/passwd"));
        assert!(!valid_id("0123456789ABCDEF0123456789ABCDEF"));
        assert!(!valid_owner("../x"));
        assert_eq!(ext_of("a/b/../evil.PNG"), "png");
        assert_eq!(ext_of("run.sh"), "bin");
        assert_eq!(clean_name("  \u{7}  ", 10), "untitled");
    }
}
