//! FrameCraft HTTP server: axum API + embedded web UI. Also used by the Tauri shell.

use axum::{
    body::Body,
    extract::{DefaultBodyLimit, Multipart, Path, Query, Request, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use framecraft_core::{InputFile, Report, Settings};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::Write;
use std::panic::AssertUnwindSafe;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::Semaphore;

pub const VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(rust_embed::RustEmbed)]
#[folder = "../../web/"]
struct WebAssets;

#[derive(Debug, Clone)]
pub struct Config {
    pub addr: String,
    pub max_upload_mb: usize,
    pub max_jobs: usize,
    pub ttl_min: u64,
    pub token: Option<String>,
}

impl Default for Config {
    fn default() -> Self {
        Config { addr: "0.0.0.0:8080".into(), max_upload_mb: 200, max_jobs: 2, ttl_min: 60, token: None }
    }
}

impl Config {
    /// Read `FRAMECRAFT_ADDR`, `_MAX_UPLOAD_MB`, `_MAX_JOBS`, `_TTL_MIN`, `_TOKEN`.
    pub fn from_env() -> Config {
        let d = Config::default();
        let num = |k: &str, def: usize| std::env::var(k).ok().and_then(|v| v.parse().ok()).unwrap_or(def);
        Config {
            addr: std::env::var("FRAMECRAFT_ADDR").unwrap_or(d.addr),
            max_upload_mb: num("FRAMECRAFT_MAX_UPLOAD_MB", d.max_upload_mb).max(1),
            max_jobs: num("FRAMECRAFT_MAX_JOBS", d.max_jobs).max(1),
            ttl_min: num("FRAMECRAFT_TTL_MIN", d.ttl_min as usize).max(1) as u64,
            token: std::env::var("FRAMECRAFT_TOKEN").ok().filter(|t| !t.trim().is_empty()),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Status {
    Queued,
    Running,
    Done,
    Error,
}

struct Job {
    name: String,
    created: Instant,
    status: Mutex<Status>,
    progress: AtomicU32,
    stage: Mutex<String>,
    report: Mutex<Option<Report>>,
    error: Mutex<Option<String>>,
}

pub struct AppState {
    cfg: Config,
    jobs: Mutex<HashMap<String, Arc<Job>>>,
    sem: Arc<Semaphore>,
}

/// Upper bound on jobs kept in memory (queued + finished) to cap RAM use.
const MAX_STORED_JOBS: usize = 500;

type ApiResult<T> = Result<T, (StatusCode, String)>;

fn err(code: StatusCode, msg: impl Into<String>) -> (StatusCode, String) {
    (code, msg.into())
}

pub fn router(cfg: Config) -> Router {
    let state =
        Arc::new(AppState { sem: Arc::new(Semaphore::new(cfg.max_jobs)), cfg, jobs: Mutex::new(HashMap::new()) });
    spawn_reaper(state.clone());
    let limit = state.cfg.max_upload_mb * 1024 * 1024;
    let api = Router::new()
        .route("/jobs", post(create_job))
        .route("/jobs/{id}", get(job_status).delete(delete_job))
        .route("/jobs/{id}/files/{name}", get(job_file).delete(delete_file))
        .route("/jobs/{id}/zip", get(job_zip))
        .route("/zip", get(multi_zip))
        .route_layer(middleware::from_fn_with_state(state.clone(), auth))
        .route("/info", get(info))
        .layer(DefaultBodyLimit::max(limit));
    Router::new()
        .nest("/api", api)
        .route("/healthz", get(|| async { "ok" }))
        .fallback(static_file)
        .layer(middleware::from_fn(security_headers))
        .with_state(state)
}

/// Bind and serve until ctrl-c. Returns the bound address via `on_bound`.
pub async fn serve(cfg: Config, listener: tokio::net::TcpListener) -> anyhow::Result<()> {
    axum::serve(listener, router(cfg))
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await?;
    Ok(())
}

fn spawn_reaper(state: Arc<AppState>) {
    if tokio::runtime::Handle::try_current().is_err() {
        return;
    }
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(30));
        loop {
            tick.tick().await;
            let ttl = Duration::from_secs(state.cfg.ttl_min * 60);
            state.jobs.lock().unwrap().retain(|_, j| {
                let finished = matches!(*j.status.lock().unwrap(), Status::Done | Status::Error);
                !(finished && j.created.elapsed() > ttl)
            });
        }
    });
}

async fn security_headers(req: Request, next: Next) -> Response {
    let mut res = next.run(req).await;
    let h = res.headers_mut();
    h.insert("x-content-type-options", HeaderValue::from_static("nosniff"));
    h.insert("referrer-policy", HeaderValue::from_static("no-referrer"));
    h.insert("x-frame-options", HeaderValue::from_static("DENY"));
    res
}

fn ct_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

async fn auth(State(st): State<Arc<AppState>>, req: Request, next: Next) -> Response {
    if let Some(token) = &st.cfg.token {
        let bearer = req
            .headers()
            .get(header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.strip_prefix("Bearer "))
            .map(str::to_owned);
        let query =
            req.uri().query().and_then(|q| q.split('&').find_map(|kv| kv.strip_prefix("token=")).map(|v| v.to_owned()));
        let ok = [bearer, query].into_iter().flatten().any(|t| ct_eq(t.as_bytes(), token.as_bytes()));
        if !ok {
            return (StatusCode::UNAUTHORIZED, "missing or wrong token").into_response();
        }
    }
    next.run(req).await
}

#[derive(Serialize)]
struct Info {
    name: &'static str,
    version: &'static str,
    max_jobs: usize,
    max_upload_mb: usize,
    ttl_min: u64,
    max_frames: usize,
    auth_required: bool,
    formats: [&'static str; 4],
    presets: [&'static str; 4],
}

async fn info(State(st): State<Arc<AppState>>) -> Json<Info> {
    Json(Info {
        name: "FrameCraft",
        version: VERSION,
        max_jobs: st.cfg.max_jobs,
        max_upload_mb: st.cfg.max_upload_mb,
        ttl_min: st.cfg.ttl_min,
        max_frames: framecraft_core::MAX_FRAMES,
        auth_required: st.cfg.token.is_some(),
        formats: ["apng", "webp", "lottie", "dotlottie"],
        presets: ["mobile-tiny", "balanced", "high", "lossless"],
    })
}

#[derive(Serialize)]
struct Created {
    id: String,
}

async fn create_job(State(st): State<Arc<AppState>>, mut mp: Multipart) -> ApiResult<Json<Created>> {
    let mut settings = Settings::default();
    let mut files = Vec::new();
    while let Some(field) = mp.next_field().await.map_err(multipart_err)? {
        match field.name().unwrap_or("") {
            "settings" => {
                let text = field.text().await.map_err(multipart_err)?;
                settings =
                    serde_json::from_str(&text).map_err(|e| err(StatusCode::BAD_REQUEST, format!("settings: {e}")))?;
            }
            "frames" | "frames[]" => {
                let name = field.file_name().unwrap_or("frame").to_string();
                let bytes = field.bytes().await.map_err(multipart_err)?;
                if !bytes.is_empty() {
                    files.push(InputFile::new(name, bytes.to_vec()));
                }
            }
            _ => {}
        }
    }
    if files.is_empty() {
        return Err(err(StatusCode::BAD_REQUEST, "no frames uploaded"));
    }
    if files.len() > framecraft_core::MAX_FRAMES {
        return Err(err(StatusCode::BAD_REQUEST, format!("too many frames (max {})", framecraft_core::MAX_FRAMES)));
    }
    let settings = settings.normalized();
    let id = uuid::Uuid::new_v4().simple().to_string();
    let job = Arc::new(Job {
        name: settings.name.clone(),
        created: Instant::now(),
        status: Mutex::new(Status::Queued),
        progress: AtomicU32::new(0),
        stage: Mutex::new("queued".into()),
        report: Mutex::new(None),
        error: Mutex::new(None),
    });
    {
        let mut jobs = st.jobs.lock().unwrap();
        if jobs.len() >= MAX_STORED_JOBS {
            return Err(err(StatusCode::SERVICE_UNAVAILABLE, "server busy, try again later"));
        }
        jobs.insert(id.clone(), job.clone());
    }
    let sem = st.sem.clone();
    tokio::spawn(async move {
        let Ok(_permit) = sem.acquire_owned().await else {
            return;
        };
        *job.status.lock().unwrap() = Status::Running;
        let j = job.clone();
        let res = tokio::task::spawn_blocking(move || {
            let progress = |p: f32, stage: &str| {
                j.progress.store((p.clamp(0.0, 1.0) * 1000.0) as u32, Ordering::Relaxed);
                *j.stage.lock().unwrap() = stage.to_string();
            };
            std::panic::catch_unwind(AssertUnwindSafe(|| framecraft_core::render(&files, &settings, &progress)))
        })
        .await;
        let outcome = match res {
            Ok(Ok(Ok(report))) => Ok(report),
            Ok(Ok(Err(e))) => Err(e.to_string()),
            Ok(Err(_)) | Err(_) => Err("internal error while encoding (the job panicked)".to_string()),
        };
        match outcome {
            Ok(r) => {
                *job.report.lock().unwrap() = Some(r);
                job.progress.store(1000, Ordering::Relaxed);
                *job.status.lock().unwrap() = Status::Done;
            }
            Err(e) => {
                *job.error.lock().unwrap() = Some(e);
                *job.status.lock().unwrap() = Status::Error;
            }
        }
    });
    Ok(Json(Created { id }))
}

/// Multipart errors keep their real status (413 when the upload is over FRAMECRAFT_MAX_UPLOAD_MB).
fn multipart_err(e: axum::extract::multipart::MultipartError) -> (StatusCode, String) {
    let status = e.status();
    let msg = if status == StatusCode::PAYLOAD_TOO_LARGE {
        "upload is larger than this server allows (FRAMECRAFT_MAX_UPLOAD_MB)".to_string()
    } else {
        e.body_text()
    };
    (status, msg)
}

fn get_job(st: &AppState, id: &str) -> ApiResult<Arc<Job>> {
    st.jobs.lock().unwrap().get(id).cloned().ok_or_else(|| err(StatusCode::NOT_FOUND, "job not found (expired?)"))
}

#[derive(Serialize)]
struct OutputView {
    name: String,
    format: framecraft_core::Format,
    mime: &'static str,
    size: usize,
    quality: u8,
    encode_ms: u64,
    width: u32,
    height: u32,
    note: Option<String>,
    url: String,
}

async fn job_status(State(st): State<Arc<AppState>>, Path(id): Path<String>) -> ApiResult<Json<serde_json::Value>> {
    let job = get_job(&st, &id)?;
    let report = job.report.lock().unwrap();
    let report_json = report.as_ref().map(|r| {
        let outputs: Vec<OutputView> = r
            .outputs
            .iter()
            .map(|o| OutputView {
                name: o.name.clone(),
                format: o.format,
                mime: o.mime,
                size: o.size,
                quality: o.quality,
                encode_ms: o.encode_ms,
                width: o.width,
                height: o.height,
                note: o.note.clone(),
                url: format!("/api/jobs/{id}/files/{}", o.name),
            })
            .collect();
        serde_json::json!({"outputs": outputs, "warnings": r.warnings, "stats": r.stats})
    });
    Ok(Json(serde_json::json!({
        "id": id,
        "name": job.name,
        "status": *job.status.lock().unwrap(),
        "progress": job.progress.load(Ordering::Relaxed) as f32 / 1000.0,
        "stage": *job.stage.lock().unwrap(),
        "error": *job.error.lock().unwrap(),
        "report": report_json,
    })))
}

async fn delete_job(State(st): State<Arc<AppState>>, Path(id): Path<String>) -> StatusCode {
    match st.jobs.lock().unwrap().remove(&id) {
        Some(_) => StatusCode::NO_CONTENT,
        None => StatusCode::NOT_FOUND,
    }
}

/// Remove one generated file from a finished job (it disappears from zips too).
async fn delete_file(State(st): State<Arc<AppState>>, Path((id, name)): Path<(String, String)>) -> StatusCode {
    let Ok(job) = get_job(&st, &id) else { return StatusCode::NOT_FOUND };
    let mut report = job.report.lock().unwrap();
    let Some(r) = report.as_mut() else { return StatusCode::NOT_FOUND };
    let before = r.outputs.len();
    r.outputs.retain(|o| o.name != name);
    if r.outputs.len() < before {
        StatusCode::NO_CONTENT
    } else {
        StatusCode::NOT_FOUND
    }
}

fn download(bytes: Vec<u8>, mime: &str, name: &str) -> Response {
    let mut h = HeaderMap::new();
    h.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_str(mime).unwrap_or(HeaderValue::from_static("application/octet-stream")),
    );
    let safe: String = name.chars().filter(|c| c.is_ascii_alphanumeric() || "._-".contains(*c)).collect();
    if let Ok(v) = HeaderValue::from_str(&format!("inline; filename=\"{safe}\"")) {
        h.insert(header::CONTENT_DISPOSITION, v);
    }
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("private, max-age=3600"));
    (h, Body::from(bytes)).into_response()
}

async fn job_file(State(st): State<Arc<AppState>>, Path((id, name)): Path<(String, String)>) -> ApiResult<Response> {
    let job = get_job(&st, &id)?;
    let report = job.report.lock().unwrap();
    let r = report.as_ref().ok_or_else(|| err(StatusCode::CONFLICT, "job not finished"))?;
    let o = r.outputs.iter().find(|o| o.name == name).ok_or_else(|| err(StatusCode::NOT_FOUND, "no such file"))?;
    // APNG is served as image/png for the widest <img> support.
    let mime = if o.mime == "image/apng" { "image/png" } else { o.mime };
    Ok(download(o.bytes.clone(), mime, &o.name))
}

fn zip_jobs(jobs: &[Arc<Job>], folders: bool) -> ApiResult<Vec<u8>> {
    let mut zw = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let opts = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    let mut used: HashMap<String, usize> = HashMap::new();
    for job in jobs {
        let report = job.report.lock().unwrap();
        let Some(r) = report.as_ref() else { continue };
        let n = used.entry(job.name.clone()).or_insert(0);
        *n += 1;
        let folder = if *n > 1 { format!("{}_{}", job.name, n) } else { job.name.clone() };
        for o in &r.outputs {
            let path = if folders { format!("{folder}/{}", o.name) } else { o.name.clone() };
            zw.start_file(path, opts).map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
            zw.write_all(&o.bytes).map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
        }
    }
    Ok(zw.finish().map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?.into_inner())
}

async fn job_zip(State(st): State<Arc<AppState>>, Path(id): Path<String>) -> ApiResult<Response> {
    let job = get_job(&st, &id)?;
    let name = format!("{}.zip", job.name);
    let bytes = zip_jobs(&[job], false)?;
    Ok(download(bytes, "application/zip", &name))
}

#[derive(Deserialize)]
struct ZipQuery {
    ids: String,
}

async fn multi_zip(State(st): State<Arc<AppState>>, Query(q): Query<ZipQuery>) -> ApiResult<Response> {
    let jobs: Vec<Arc<Job>> =
        q.ids.split(',').filter(|s| !s.is_empty()).take(200).map(|id| get_job(&st, id)).collect::<ApiResult<_>>()?;
    if jobs.is_empty() {
        return Err(err(StatusCode::BAD_REQUEST, "no ids"));
    }
    Ok(download(zip_jobs(&jobs, true)?, "application/zip", "framecraft.zip"))
}

async fn static_file(req: Request) -> Response {
    let path = req.uri().path().trim_start_matches('/');
    let path = if path.is_empty() { "index.html" } else { path };
    match WebAssets::get(path).or_else(|| (!path.contains('.')).then(|| WebAssets::get("index.html")).flatten()) {
        Some(f) => {
            let mime = f.metadata.mimetype().to_string();
            let cache = if path == "index.html" || path == "sw.js" { "no-cache" } else { "public, max-age=300" };
            ([(header::CONTENT_TYPE, mime), (header::CACHE_CONTROL, cache.to_string())], f.data.into_owned())
                .into_response()
        }
        None => (StatusCode::NOT_FOUND, "not found").into_response(),
    }
}
