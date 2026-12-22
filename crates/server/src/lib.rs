//! janimate HTTP server: axum API + embedded web UI. Also used by the Tauri shell.

pub mod accounts;
pub mod branding;
pub mod projects;

use accounts::{AccountError, Accounts, Role, UserPatch, UserView, SESSION_COOKIE};
use axum::{
    body::Body,
    extract::{DefaultBodyLimit, Extension, Multipart, Path, Query, Request, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, patch, post, put},
    Json, Router,
};
use janimate_core::{InputFile, Report, Settings};
use projects::ProjectError;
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
    /// Folder for `users.json`. Setting it turns on user accounts (sign-in page, Users dashboard).
    pub data_dir: Option<std::path::PathBuf>,
    /// First admin, created only when there are no users yet: (username, password).
    pub admin: Option<(String, String)>,
    /// Always mark the session cookie `Secure` (it is also set when the proxy sends `X-Forwarded-Proto: https`).
    pub secure_cookie: bool,
    /// Disk space each person may use for saved projects (needs `data_dir`).
    pub project_quota_mb: u64,
    /// Let people create their own account from the sign-in page; an admin approves it before it works.
    pub signup: bool,
}

impl Default for Config {
    fn default() -> Self {
        Config {
            addr: "0.0.0.0:8080".into(),
            max_upload_mb: 200,
            max_jobs: 2,
            ttl_min: 60,
            token: None,
            data_dir: None,
            admin: None,
            secure_cookie: false,
            project_quota_mb: 500,
            signup: true,
        }
    }
}

/// Read a setting from `JANIMATE_<name>`, falling back to the old `FRAMECRAFT_<name>` so existing
/// deployments keep working after the rename.
pub fn env_var(name: &str) -> Result<String, std::env::VarError> {
    std::env::var(format!("JANIMATE_{name}")).or_else(|_| std::env::var(format!("FRAMECRAFT_{name}")))
}

impl Config {
    /// Read `JANIMATE_ADDR`, `_MAX_UPLOAD_MB`, `_MAX_JOBS`, `_TTL_MIN`, `_TOKEN`, `_DATA_DIR`,
    /// `_ADMIN_USER`, `_ADMIN_PASSWORD`, `_SECURE_COOKIE`, `_PROJECT_QUOTA_MB`.
    pub fn from_env() -> Config {
        let d = Config::default();
        let num = |k: &str, def: usize| env_var(k).ok().and_then(|v| v.parse().ok()).unwrap_or(def);
        Config {
            addr: env_var("ADDR").unwrap_or(d.addr),
            max_upload_mb: num("MAX_UPLOAD_MB", d.max_upload_mb).max(1),
            max_jobs: num("MAX_JOBS", d.max_jobs).max(1),
            ttl_min: num("TTL_MIN", d.ttl_min as usize).max(1) as u64,
            token: env_var("TOKEN").ok().filter(|t| !t.trim().is_empty()),
            data_dir: env_var("DATA_DIR").ok().filter(|t| !t.trim().is_empty()).map(Into::into),
            admin: env_var("ADMIN_PASSWORD").ok().filter(|t| !t.is_empty()).map(|pw| {
                let user = env_var("ADMIN_USER").ok().filter(|t| !t.trim().is_empty());
                (user.unwrap_or_else(|| "admin".into()), pw)
            }),
            project_quota_mb: num("PROJECT_QUOTA_MB", d.project_quota_mb as usize) as u64,
            signup: !matches!(env_var("SIGNUP").as_deref(), Ok("0") | Ok("false") | Ok("no") | Ok("off")),
            secure_cookie: matches!(env_var("SECURE_COOKIE").as_deref(), Ok("1") | Ok("true") | Ok("yes")),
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
    /// User id of the person who started it (accounts mode); `None` for token/open access.
    owner: Option<String>,
    created: Instant,
    /// When encoding ended; the job and its files are deleted `ttl_min` after this.
    finished: Mutex<Option<Instant>>,
    status: Mutex<Status>,
    progress: AtomicU32,
    stage: Mutex<String>,
    report: Mutex<Option<Report>>,
    error: Mutex<Option<String>>,
}

pub struct AppState {
    cfg: Config,
    accounts: Option<Accounts>,
    projects: Option<projects::Store>,
    /// Brand colour + replacement icons (needs `data_dir`).
    branding: Option<branding::Branding>,
    /// Argon2 is deliberately slow: cap how many password checks run at once so a login flood cannot eat every core.
    hashing: Arc<Semaphore>,
    jobs: Mutex<HashMap<String, Arc<Job>>>,
    sem: Arc<Semaphore>,
}

/// Upper bound on jobs kept in memory (queued + finished) to cap RAM use.
const MAX_STORED_JOBS: usize = 500;

type ApiResult<T> = Result<T, (StatusCode, String)>;

fn err(code: StatusCode, msg: impl Into<String>) -> (StatusCode, String) {
    (code, msg.into())
}

/// Build the app. Panics if the user store in `data_dir` cannot be opened; use [`try_router`] to handle that.
pub fn router(cfg: Config) -> Router {
    try_router(cfg).expect("open the user store")
}

pub fn try_router(cfg: Config) -> anyhow::Result<Router> {
    let accounts = match &cfg.data_dir {
        Some(dir) => Some(Accounts::open(dir.clone(), cfg.admin.clone()).map_err(|e| anyhow::anyhow!("{e}"))?),
        None => None,
    };
    if accounts.as_ref().is_some_and(|a| a.is_empty()) {
        eprintln!(
            "janimate: user accounts are on but there are no users yet. Set JANIMATE_ADMIN_PASSWORD \
             (and optionally JANIMATE_ADMIN_USER) or run `janimate user add NAME --admin`."
        );
    }
    let projects = cfg.data_dir.as_ref().map(|d| projects::Store::new(d, cfg.project_quota_mb));
    let branding = cfg.data_dir.as_ref().map(|d| branding::Branding::open(d));
    let state = Arc::new(AppState {
        sem: Arc::new(Semaphore::new(cfg.max_jobs)),
        hashing: Arc::new(Semaphore::new(2)),
        cfg,
        accounts,
        projects,
        branding,
        jobs: Mutex::new(HashMap::new()),
    });
    spawn_reaper(state.clone());
    let limit = state.cfg.max_upload_mb * 1024 * 1024;
    let api = Router::new()
        .route("/jobs", post(create_job))
        .route("/estimate", post(estimate))
        .route("/jobs/{id}", get(job_status).delete(delete_job))
        .route("/jobs/{id}/files/{name}", get(job_file).delete(delete_file))
        .route("/jobs/{id}/zip", get(job_zip))
        .route("/zip", get(multi_zip))
        .route("/me/password", post(change_password))
        .route("/users", get(list_users).post(create_user).layer(DefaultBodyLimit::max(SMALL_BODY)))
        .route("/users/{id}", patch(update_user).delete(delete_user).layer(DefaultBodyLimit::max(SMALL_BODY)))
        .route("/projects", get(list_projects).post(save_project))
        .route("/projects/{id}", get(get_project).post(save_project_as).delete(delete_project))
        .route("/projects/{id}/frames/{n}", get(project_frame))
        .route("/branding", put(set_brand_colors).delete(reset_branding).layer(DefaultBodyLimit::max(SMALL_BODY)))
        .route(
            "/branding/icons/{name}",
            put(set_brand_icon).delete(reset_brand_icon).layer(DefaultBodyLimit::max(branding::MAX_SVG + 1024)),
        )
        .route(
            "/branding/logo",
            put(set_brand_logo).delete(reset_brand_logo).layer(DefaultBodyLimit::max(branding::MAX_LOGO + 1024)),
        )
        .route_layer(middleware::from_fn_with_state(state.clone(), auth))
        .route("/info", get(info))
        // A closing page sends this with navigator.sendBeacon, which browsers may send without the sign-in cookie.
        // The random 128-bit job id is the permission: it is only ever given to the person who started the job,
        // and this can only delete temporary files (nothing is returned).
        .route("/jobs/{id}/discard", post(discard_job))
        .route("/me", get(me))
        // Branding is public: the sign-in page uses the brand colour and icons too.
        .route("/branding", get(get_branding))
        .route("/branding/icons/{name}", get(brand_icon))
        .route("/branding/logo/{file}", get(brand_logo))
        .route("/login", post(login).layer(DefaultBodyLimit::max(SMALL_BODY)))
        .route("/register", post(register).layer(DefaultBodyLimit::max(SMALL_BODY)))
        .route("/logout", post(logout))
        .layer(DefaultBodyLimit::max(limit))
        .layer(middleware::from_fn(same_origin));
    Ok(Router::new()
        .nest("/api", api)
        .route("/healthz", get(|| async { "ok" }))
        .fallback(static_file)
        .layer(middleware::from_fn(security_headers))
        .with_state(state))
}

/// Bind and serve until ctrl-c. Returns the bound address via `on_bound`.
pub async fn serve(cfg: Config, listener: tokio::net::TcpListener) -> anyhow::Result<()> {
    axum::serve(listener, try_router(cfg)?)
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
            // Finished jobs go `ttl` after they finish; anything stuck for a day goes too.
            state.jobs.lock().unwrap().retain(|_, j| {
                let done_for = j.finished.lock().unwrap().map(|t| t.elapsed());
                !(done_for.is_some_and(|d| d > ttl) || j.created.elapsed() > Duration::from_secs(86400))
            });
        }
    });
}

/// Body limit for small JSON requests (sign-in, user edits) so they cannot be used to upload hundreds of MB.
const SMALL_BODY: usize = 64 * 1024;

/// What the page may load: only its own files. `wasm-unsafe-eval` is needed by the dotLottie player's WASM;
/// `blob:`/`data:` images are the frames the browser itself made. Inline styles are used for sizes set from JS.
const CSP: &str = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; \
img-src 'self' blob: data:; media-src 'self' blob:; connect-src 'self' blob: data:; worker-src 'self' blob:; \
font-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

async fn security_headers(req: Request, next: Next) -> Response {
    let mut res = next.run(req).await;
    let h = res.headers_mut();
    h.insert("x-content-type-options", HeaderValue::from_static("nosniff"));
    h.insert("referrer-policy", HeaderValue::from_static("no-referrer"));
    h.insert("x-frame-options", HeaderValue::from_static("DENY"));
    h.insert("cross-origin-opener-policy", HeaderValue::from_static("same-origin"));
    h.insert("permissions-policy", HeaderValue::from_static("camera=(), microphone=(), geolocation=(), payment=()"));
    if !h.contains_key("content-security-policy") {
        h.insert("content-security-policy", HeaderValue::from_static(CSP));
    }
    res
}

/// Defence in depth against cross-site requests: a browser always sends `Origin` on POST/PATCH/DELETE, so if it
/// names another site the request is refused (the SameSite=Strict cookie already stops most of these).
async fn same_origin(req: Request, next: Next) -> Response {
    let unsafe_method = !matches!(req.method().as_str(), "GET" | "HEAD" | "OPTIONS");
    if unsafe_method {
        if let Some(origin) = req.headers().get(header::ORIGIN).and_then(|v| v.to_str().ok()) {
            let host = req.headers().get(header::HOST).and_then(|v| v.to_str().ok()).unwrap_or("");
            let origin_host = origin.split("://").nth(1).unwrap_or("");
            if origin != "null" && !host.is_empty() && !origin_host.eq_ignore_ascii_case(host) {
                return (StatusCode::FORBIDDEN, "cross-site request refused").into_response();
            }
        }
    }
    next.run(req).await
}

fn ct_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// Who is calling. Set by the `auth` middleware on every protected route.
#[derive(Clone, Debug)]
pub enum Identity {
    /// No protection configured (local/desktop use).
    Open,
    /// The shared `JANIMATE_TOKEN` (CLI, scripts).
    Token,
    /// A signed-in person.
    User(UserView),
}

impl Identity {
    /// May this caller see a job started by `owner`? Admins and the shared token see everything.
    fn can_see(&self, owner: &Option<String>) -> bool {
        match self {
            Identity::Open | Identity::Token => true,
            Identity::User(u) => u.role == Role::Admin || owner.as_deref() == Some(u.id.as_str()),
        }
    }
    fn user_id(&self) -> Option<&str> {
        match self {
            Identity::User(u) => Some(u.id.as_str()),
            _ => None,
        }
    }
}

fn cookie_value(headers: &HeaderMap, name: &str) -> Option<String> {
    headers.get_all(header::COOKIE).iter().filter_map(|v| v.to_str().ok()).flat_map(|v| v.split(';')).find_map(|kv| {
        let (k, v) = kv.trim().split_once('=')?;
        (k == name && !v.is_empty()).then(|| v.to_string())
    })
}

fn session_identity(st: &AppState, headers: &HeaderMap) -> Option<(String, UserView)> {
    let acc = st.accounts.as_ref()?;
    let token = cookie_value(headers, SESSION_COOKIE)?;
    acc.session_user(&token).map(|u| (token, u))
}

async fn auth(State(st): State<Arc<AppState>>, mut req: Request, next: Next) -> Response {
    let mut who = None;
    if let Some(token) = &st.cfg.token {
        let bearer = req
            .headers()
            .get(header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.strip_prefix("Bearer "))
            .map(str::to_owned);
        let query =
            req.uri().query().and_then(|q| q.split('&').find_map(|kv| kv.strip_prefix("token=")).map(|v| v.to_owned()));
        if [bearer, query].into_iter().flatten().any(|t| ct_eq(t.as_bytes(), token.as_bytes())) {
            who = Some(Identity::Token);
        }
    }
    if who.is_none() {
        who = session_identity(&st, req.headers()).map(|(_, u)| Identity::User(u));
    }
    let who = match who {
        Some(w) => w,
        None if st.cfg.token.is_none() && st.accounts.is_none() => Identity::Open,
        None => {
            let msg = if st.accounts.is_some() { "please sign in" } else { "missing or wrong token" };
            return (StatusCode::UNAUTHORIZED, msg).into_response();
        }
    };
    req.extensions_mut().insert(who);
    next.run(req).await
}

fn account_err(e: AccountError) -> (StatusCode, String) {
    let code = match e {
        AccountError::BadRequest(_) => StatusCode::BAD_REQUEST,
        AccountError::NotFound => StatusCode::NOT_FOUND,
        AccountError::Conflict(_) => StatusCode::CONFLICT,
        AccountError::Locked => StatusCode::TOO_MANY_REQUESTS,
        AccountError::BadLogin => StatusCode::UNAUTHORIZED,
        AccountError::Pending => StatusCode::FORBIDDEN,
        AccountError::Io(_) => StatusCode::INTERNAL_SERVER_ERROR,
    };
    (code, e.to_string())
}

fn accounts_of(st: &AppState) -> ApiResult<&Accounts> {
    st.accounts.as_ref().ok_or_else(|| err(StatusCode::NOT_FOUND, "user accounts are off (set JANIMATE_DATA_DIR)"))
}

fn require_admin(who: &Identity) -> ApiResult<Option<&str>> {
    match who {
        Identity::User(u) if u.role == Role::Admin => Ok(Some(u.id.as_str())),
        Identity::Token => Ok(None),
        _ => Err(err(StatusCode::FORBIDDEN, "admins only")),
    }
}

fn session_cookie(st: &AppState, headers: &HeaderMap, value: &str, max_age: u64) -> HeaderValue {
    let https = st.cfg.secure_cookie
        || headers
            .get("x-forwarded-proto")
            .and_then(|v| v.to_str().ok())
            .is_some_and(|v| v.eq_ignore_ascii_case("https"));
    let secure = if https { "; Secure" } else { "" };
    HeaderValue::from_str(&format!(
        "{SESSION_COOKIE}={value}; Path=/; HttpOnly; SameSite=Strict; Max-Age={max_age}{secure}"
    ))
    .expect("cookie is ASCII")
}

#[derive(Deserialize)]
struct LoginBody {
    username: String,
    password: String,
}

async fn login(State(st): State<Arc<AppState>>, headers: HeaderMap, Json(b): Json<LoginBody>) -> ApiResult<Response> {
    let st2 = st.clone();
    accounts_of(&st)?;
    let _permit = st.hashing.clone().acquire_owned().await.map_err(|_| err(StatusCode::SERVICE_UNAVAILABLE, "busy"))?;
    let (token, user) = tokio::task::spawn_blocking(move || {
        st2.accounts.as_ref().expect("checked above").login(&b.username, &b.password)
    })
    .await
    .map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "login failed"))?
    .map_err(account_err)?;
    let cookie = session_cookie(&st, &headers, &token, accounts::SESSION_DAYS * 86400);
    Ok(([(header::SET_COOKIE, cookie)], Json(serde_json::json!({ "user": user }))).into_response())
}

async fn register(
    State(st): State<Arc<AppState>>,
    Json(b): Json<LoginBody>,
) -> ApiResult<(StatusCode, Json<serde_json::Value>)> {
    accounts_of(&st)?;
    if !st.cfg.signup {
        return Err(err(StatusCode::FORBIDDEN, "sign-up is turned off; ask an admin for an account"));
    }
    let st2 = st.clone();
    let _permit = st.hashing.clone().acquire_owned().await.map_err(|_| err(StatusCode::SERVICE_UNAVAILABLE, "busy"))?;
    let user = tokio::task::spawn_blocking(move || {
        st2.accounts.as_ref().expect("checked above").register(&b.username, &b.password)
    })
    .await
    .map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "could not sign up"))?
    .map_err(account_err)?;
    Ok((StatusCode::ACCEPTED, Json(serde_json::json!({ "pending": true, "username": user.username }))))
}

async fn logout(State(st): State<Arc<AppState>>, headers: HeaderMap) -> Response {
    if let (Some(acc), Some(t)) = (st.accounts.as_ref(), cookie_value(&headers, SESSION_COOKIE)) {
        acc.logout(&t);
    }
    let cookie = session_cookie(&st, &headers, "", 0);
    (StatusCode::NO_CONTENT, [(header::SET_COOKIE, cookie)]).into_response()
}

async fn me(State(st): State<Arc<AppState>>, headers: HeaderMap) -> Json<serde_json::Value> {
    let user = session_identity(&st, &headers).map(|(_, u)| u);
    Json(serde_json::json!({
        "accounts": st.accounts.is_some(),
        "setup_needed": st.accounts.as_ref().is_some_and(|a| a.is_empty()),
        "signup": st.accounts.is_some() && st.cfg.signup,
        "user": user,
    }))
}

#[derive(Deserialize)]
struct PasswordBody {
    current: String,
    new: String,
}

async fn change_password(
    State(st): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(b): Json<PasswordBody>,
) -> ApiResult<StatusCode> {
    let acc = accounts_of(&st)?;
    let (token, user) =
        session_identity(&st, &headers).ok_or_else(|| err(StatusCode::UNAUTHORIZED, "please sign in"))?;
    acc.change_password(&user.id, &b.current, &b.new, &token).map_err(account_err)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn list_users(
    State(st): State<Arc<AppState>>,
    Extension(who): Extension<Identity>,
) -> ApiResult<Json<serde_json::Value>> {
    require_admin(&who)?;
    let acc = accounts_of(&st)?;
    let users = acc.list();
    let jobs = st.jobs.lock().unwrap();
    let running =
        jobs.values().filter(|j| matches!(*j.status.lock().unwrap(), Status::Queued | Status::Running)).count();
    Ok(Json(serde_json::json!({
        "users": users,
        "stats": {
            "users": users.len(),
            "admins": users.iter().filter(|u| u.role == Role::Admin).count(),
            "disabled": users.iter().filter(|u| u.disabled).count(),
            "pending": users.iter().filter(|u| u.pending).count(),
            "signed_in": acc.active_sessions(),
            "jobs_stored": jobs.len(),
            "jobs_running": running,
            "jobs_total": users.iter().map(|u| u.jobs).sum::<u64>(),
        }
    })))
}

#[derive(Deserialize)]
struct NewUser {
    username: String,
    password: String,
    #[serde(default = "default_role")]
    role: Role,
}
fn default_role() -> Role {
    Role::User
}

async fn create_user(
    State(st): State<Arc<AppState>>,
    Extension(who): Extension<Identity>,
    Json(b): Json<NewUser>,
) -> ApiResult<(StatusCode, Json<UserView>)> {
    require_admin(&who)?;
    let st2 = st.clone();
    accounts_of(&st)?;
    let user = tokio::task::spawn_blocking(move || {
        st2.accounts.as_ref().expect("checked above").create(&b.username, &b.password, b.role)
    })
    .await
    .map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "could not create the user"))?
    .map_err(account_err)?;
    Ok((StatusCode::CREATED, Json(user)))
}

async fn update_user(
    State(st): State<Arc<AppState>>,
    Extension(who): Extension<Identity>,
    Path(id): Path<String>,
    Json(b): Json<UserPatch>,
) -> ApiResult<Json<UserView>> {
    let acting = require_admin(&who)?.map(str::to_owned);
    accounts_of(&st)?;
    let st2 = st.clone();
    let user = tokio::task::spawn_blocking(move || {
        st2.accounts.as_ref().expect("checked above").update(&id, b, acting.as_deref())
    })
    .await
    .map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "could not update the user"))?
    .map_err(account_err)?;
    Ok(Json(user))
}

async fn delete_user(
    State(st): State<Arc<AppState>>,
    Extension(who): Extension<Identity>,
    Path(id): Path<String>,
) -> ApiResult<StatusCode> {
    let acting = require_admin(&who)?;
    accounts_of(&st)?.delete(&id, acting).map_err(account_err)?;
    st.jobs.lock().unwrap().retain(|_, j| j.owner.as_deref() != Some(id.as_str()));
    if let Some(p) = &st.projects {
        p.delete_owner(&id);
    }
    Ok(StatusCode::NO_CONTENT)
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
    accounts: bool,
    signup: bool,
    projects: bool,
    formats: [&'static str; 4],
    presets: [&'static str; 4],
}

async fn info(State(st): State<Arc<AppState>>) -> Json<Info> {
    Json(Info {
        name: "janimate",
        version: VERSION,
        max_jobs: st.cfg.max_jobs,
        max_upload_mb: st.cfg.max_upload_mb,
        ttl_min: st.cfg.ttl_min,
        max_frames: janimate_core::MAX_FRAMES,
        auth_required: st.cfg.token.is_some() || st.accounts.is_some(),
        accounts: st.accounts.is_some(),
        signup: st.accounts.is_some() && st.cfg.signup,
        projects: st.projects.is_some(),
        formats: ["apng", "webp", "lottie", "dotlottie"],
        presets: ["mobile-tiny", "balanced", "high", "lossless"],
    })
}

#[derive(Serialize)]
struct Created {
    id: String,
}

/// Most sample frames an estimate encodes; the client sends a few consecutive frames, not the whole set.
const ESTIMATE_MAX_SAMPLE: usize = 12;

#[derive(Serialize)]
struct EstimateOut {
    name: String,
    format: janimate_core::Format,
    width: u32,
    height: u32,
    /// Estimated size of the full export in bytes.
    size: u64,
}

#[derive(Serialize)]
struct Estimate {
    outputs: Vec<EstimateOut>,
    sample_frames: usize,
    total_frames: usize,
    ms: u64,
}

/// Rough output sizes: encode a short run of frames with the real settings, then scale up.
/// Sizes grow with the number of frames plus a fixed part (headers, the Lottie layout), so two runs
/// (the whole sample and its first half) give both: size(n) = fixed + per_frame × n.
async fn estimate(State(st): State<Arc<AppState>>, mut mp: Multipart) -> ApiResult<Json<Estimate>> {
    let mut settings = Settings::default();
    let mut files = Vec::new();
    let mut total = 0usize;
    while let Some(field) = mp.next_field().await.map_err(multipart_err)? {
        match field.name().unwrap_or("") {
            "settings" => {
                let text = field.text().await.map_err(multipart_err)?;
                settings =
                    serde_json::from_str(&text).map_err(|e| err(StatusCode::BAD_REQUEST, format!("settings: {e}")))?;
            }
            "total" => {
                total = field.text().await.map_err(multipart_err)?.trim().parse().unwrap_or(0);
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
    if files.len() > ESTIMATE_MAX_SAMPLE {
        return Err(err(StatusCode::BAD_REQUEST, format!("too many sample frames (max {ESTIMATE_MAX_SAMPLE})")));
    }
    let n = files.len();
    let total = total.clamp(n, janimate_core::MAX_FRAMES);
    // The size search for a target would aim the sample at the whole file's target; the client caps instead.
    let settings = Settings { target_kb: None, ..settings.normalized() };
    let _permit = st.sem.clone().acquire_owned().await.map_err(|_| err(StatusCode::SERVICE_UNAVAILABLE, "busy"))?;
    let t0 = Instant::now();
    let res = tokio::task::spawn_blocking(move || {
        std::panic::catch_unwind(AssertUnwindSafe(|| {
            let quiet = |_: f32, _: &str| {};
            let full = janimate_core::render(&files, &settings, &quiet)?;
            // With every frame in the sample the size is already exact.
            let half = if n >= 4 && total > n {
                Some(janimate_core::render(&files[..n / 2], &settings, &quiet)?)
            } else {
                None
            };
            Ok::<_, janimate_core::Error>((full, half))
        }))
    })
    .await;
    let (full, half) = match res {
        Ok(Ok(Ok(r))) => r,
        Ok(Ok(Err(e))) => return Err(err(StatusCode::BAD_REQUEST, e.to_string())),
        _ => return Err(err(StatusCode::INTERNAL_SERVER_ERROR, "internal error while estimating")),
    };
    let outputs = full
        .outputs
        .iter()
        .enumerate()
        .map(|(i, o)| {
            let (sn, sz) = (n as f64, o.size as f64);
            let (fixed, per) = match half.as_ref().and_then(|h| h.outputs.get(i)) {
                Some(h) if h.format == o.format => {
                    let hn = (n / 2) as f64;
                    let per = ((sz - h.size as f64) / (sn - hn)).max(0.0);
                    ((sz - per * sn).clamp(0.0, sz), per)
                }
                _ => (0.0, sz / sn),
            };
            EstimateOut {
                name: o.name.clone(),
                format: o.format,
                width: o.width,
                height: o.height,
                size: (fixed + per * total as f64).round() as u64,
            }
        })
        .collect();
    Ok(Json(Estimate { outputs, sample_frames: n, total_frames: total, ms: t0.elapsed().as_millis() as u64 }))
}

async fn create_job(
    State(st): State<Arc<AppState>>,
    Extension(who): Extension<Identity>,
    mut mp: Multipart,
) -> ApiResult<Json<Created>> {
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
    if files.len() > janimate_core::MAX_FRAMES {
        return Err(err(StatusCode::BAD_REQUEST, format!("too many frames (max {})", janimate_core::MAX_FRAMES)));
    }
    let settings = settings.normalized();
    let id = uuid::Uuid::new_v4().simple().to_string();
    let job = Arc::new(Job {
        name: settings.name.clone(),
        owner: who.user_id().map(str::to_owned),
        created: Instant::now(),
        finished: Mutex::new(None),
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
    if let (Some(acc), Some(uid)) = (st.accounts.as_ref(), who.user_id()) {
        acc.count_job(uid);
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
            std::panic::catch_unwind(AssertUnwindSafe(|| janimate_core::render(&files, &settings, &progress)))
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
                *job.finished.lock().unwrap() = Some(Instant::now());
            }
            Err(e) => {
                *job.error.lock().unwrap() = Some(e);
                *job.status.lock().unwrap() = Status::Error;
                *job.finished.lock().unwrap() = Some(Instant::now());
            }
        }
    });
    Ok(Json(Created { id }))
}

/// Multipart errors keep their real status (413 when the upload is over JANIMATE_MAX_UPLOAD_MB).
fn multipart_err(e: axum::extract::multipart::MultipartError) -> (StatusCode, String) {
    let status = e.status();
    let msg = if status == StatusCode::PAYLOAD_TOO_LARGE {
        "upload is larger than this server allows (JANIMATE_MAX_UPLOAD_MB)".to_string()
    } else {
        e.body_text()
    };
    (status, msg)
}

/// A job the caller may see. Someone else's job looks the same as a missing one (404).
fn get_job(st: &AppState, who: &Identity, id: &str) -> ApiResult<Arc<Job>> {
    st.jobs
        .lock()
        .unwrap()
        .get(id)
        .filter(|j| who.can_see(&j.owner))
        .cloned()
        .ok_or_else(|| err(StatusCode::NOT_FOUND, "job not found (expired?)"))
}

#[derive(Serialize)]
struct OutputView {
    name: String,
    format: janimate_core::Format,
    mime: &'static str,
    size: usize,
    quality: u8,
    encode_ms: u64,
    width: u32,
    height: u32,
    note: Option<String>,
    url: String,
}

async fn job_status(
    State(st): State<Arc<AppState>>,
    Extension(who): Extension<Identity>,
    Path(id): Path<String>,
) -> ApiResult<Json<serde_json::Value>> {
    let job = get_job(&st, &who, &id)?;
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
        "expires_in": job.finished.lock().unwrap().map(|t| (st.cfg.ttl_min * 60).saturating_sub(t.elapsed().as_secs())),
        "progress": job.progress.load(Ordering::Relaxed) as f32 / 1000.0,
        "stage": *job.stage.lock().unwrap(),
        "error": *job.error.lock().unwrap(),
        "report": report_json,
    })))
}

async fn delete_job(
    State(st): State<Arc<AppState>>,
    Extension(who): Extension<Identity>,
    Path(id): Path<String>,
) -> StatusCode {
    let mut jobs = st.jobs.lock().unwrap();
    if !jobs.get(&id).is_some_and(|j| who.can_see(&j.owner)) {
        return StatusCode::NOT_FOUND;
    }
    jobs.remove(&id);
    StatusCode::NO_CONTENT
}

/// Idempotent: the page may send this twice (beacon + next visit), and either way the files are gone.
async fn discard_job(State(st): State<Arc<AppState>>, Path(id): Path<String>) -> StatusCode {
    st.jobs.lock().unwrap().remove(&id);
    StatusCode::NO_CONTENT
}

/// Remove one generated file from a finished job (it disappears from zips too).
async fn delete_file(
    State(st): State<Arc<AppState>>,
    Extension(who): Extension<Identity>,
    Path((id, name)): Path<(String, String)>,
) -> StatusCode {
    let Ok(job) = get_job(&st, &who, &id) else { return StatusCode::NOT_FOUND };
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
    // Generated files are temporary: never keep a copy in browser or proxy caches.
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("private, no-store"));
    (h, Body::from(bytes)).into_response()
}

async fn job_file(
    State(st): State<Arc<AppState>>,
    Extension(who): Extension<Identity>,
    Path((id, name)): Path<(String, String)>,
) -> ApiResult<Response> {
    let job = get_job(&st, &who, &id)?;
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

async fn job_zip(
    State(st): State<Arc<AppState>>,
    Extension(who): Extension<Identity>,
    Path(id): Path<String>,
) -> ApiResult<Response> {
    let job = get_job(&st, &who, &id)?;
    let name = format!("{}.zip", job.name);
    let bytes = zip_jobs(&[job], false)?;
    Ok(download(bytes, "application/zip", &name))
}

#[derive(Deserialize)]
struct ZipQuery {
    ids: String,
}

async fn multi_zip(
    State(st): State<Arc<AppState>>,
    Extension(who): Extension<Identity>,
    Query(q): Query<ZipQuery>,
) -> ApiResult<Response> {
    let jobs: Vec<Arc<Job>> = q
        .ids
        .split(',')
        .filter(|s| !s.is_empty())
        .take(200)
        .map(|id| get_job(&st, &who, id))
        .collect::<ApiResult<_>>()?;
    if jobs.is_empty() {
        return Err(err(StatusCode::BAD_REQUEST, "no ids"));
    }
    Ok(download(zip_jobs(&jobs, true)?, "application/zip", "janimate.zip"))
}

/* ---------- saved projects ---------- */

fn project_err(e: ProjectError) -> (StatusCode, String) {
    let code = match e {
        ProjectError::NotFound => StatusCode::NOT_FOUND,
        ProjectError::BadRequest(_) => StatusCode::BAD_REQUEST,
        ProjectError::Quota(_) => StatusCode::INSUFFICIENT_STORAGE,
        ProjectError::Io(_) => StatusCode::INTERNAL_SERVER_ERROR,
    };
    (code, e.to_string())
}

fn store_of(st: &AppState) -> ApiResult<&projects::Store> {
    st.projects
        .as_ref()
        .ok_or_else(|| err(StatusCode::NOT_FOUND, "saving projects needs JANIMATE_DATA_DIR on the server"))
}

/// Projects are private: each person has their own folder; token/open access shares one.
fn owner_of(who: &Identity) -> String {
    who.user_id().map(str::to_owned).unwrap_or_else(|| "shared".into())
}

#[derive(Serialize)]
struct ProjectSummary {
    id: String,
    name: String,
    frames: usize,
    bytes: u64,
    created: u64,
    updated: u64,
    thumb: String,
}

async fn list_projects(
    State(st): State<Arc<AppState>>,
    Extension(who): Extension<Identity>,
) -> ApiResult<Json<serde_json::Value>> {
    let store = store_of(&st)?;
    let list = store.list(&owner_of(&who)).map_err(project_err)?;
    let out: Vec<ProjectSummary> = list
        .into_iter()
        .map(|p| ProjectSummary {
            thumb: format!("/api/projects/{}/frames/0", p.id),
            id: p.id,
            name: p.name,
            frames: p.frames.len(),
            bytes: p.bytes,
            created: p.created,
            updated: p.updated,
        })
        .collect();
    Ok(Json(serde_json::json!({ "projects": out, "quota_mb": st.cfg.project_quota_mb })))
}

async fn get_project(
    State(st): State<Arc<AppState>>,
    Extension(who): Extension<Identity>,
    Path(id): Path<String>,
) -> ApiResult<Json<projects::Project>> {
    Ok(Json(store_of(&st)?.get(&owner_of(&who), &id).map_err(project_err)?))
}

async fn project_frame(
    State(st): State<Arc<AppState>>,
    Extension(who): Extension<Identity>,
    Path((id, n)): Path<(String, usize)>,
) -> ApiResult<Response> {
    let (bytes, mime, _name) = store_of(&st)?.frame(&owner_of(&who), &id, n).map_err(project_err)?;
    let mut res = download(bytes, mime, &format!("frame-{n}"));
    // An uploaded SVG opened directly must not run scripts on this site.
    res.headers_mut().insert(
        "content-security-policy",
        HeaderValue::from_static("default-src 'none'; style-src 'unsafe-inline'; sandbox"),
    );
    Ok(res)
}

async fn read_project_upload(mut mp: Multipart) -> ApiResult<(String, serde_json::Value, Vec<(String, Vec<u8>)>)> {
    let mut name = String::from("untitled");
    let mut settings = serde_json::Value::Object(Default::default());
    let mut frames = Vec::new();
    while let Some(field) = mp.next_field().await.map_err(multipart_err)? {
        match field.name().unwrap_or("") {
            "project" => {
                let text = field.text().await.map_err(multipart_err)?;
                let v: serde_json::Value =
                    serde_json::from_str(&text).map_err(|e| err(StatusCode::BAD_REQUEST, format!("project: {e}")))?;
                if let Some(n) = v.get("name").and_then(|n| n.as_str()) {
                    name = n.to_string();
                }
                if let Some(s) = v.get("settings").filter(|s| s.is_object()) {
                    if s.to_string().len() > 32 * 1024 {
                        return Err(err(StatusCode::BAD_REQUEST, "settings too large"));
                    }
                    settings = s.clone();
                }
            }
            "frames" | "frames[]" => {
                let fname = field.file_name().unwrap_or("frame").to_string();
                let bytes = field.bytes().await.map_err(multipart_err)?;
                if !bytes.is_empty() {
                    frames.push((fname, bytes.to_vec()));
                }
            }
            _ => {}
        }
        if frames.len() > janimate_core::MAX_FRAMES {
            return Err(err(StatusCode::BAD_REQUEST, format!("too many frames (max {})", janimate_core::MAX_FRAMES)));
        }
    }
    Ok((name, settings, frames))
}

async fn save_project(
    State(st): State<Arc<AppState>>,
    Extension(who): Extension<Identity>,
    mp: Multipart,
) -> ApiResult<(StatusCode, Json<projects::Project>)> {
    store_of(&st)?;
    let (name, settings, frames) = read_project_upload(mp).await?;
    let owner = owner_of(&who);
    let st2 = st.clone();
    let p = tokio::task::spawn_blocking(move || {
        st2.projects.as_ref().expect("checked above").save(&owner, None, &name, settings, frames)
    })
    .await
    .map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "save failed"))?
    .map_err(project_err)?;
    Ok((StatusCode::CREATED, Json(p)))
}

async fn save_project_as(
    State(st): State<Arc<AppState>>,
    Extension(who): Extension<Identity>,
    Path(id): Path<String>,
    mp: Multipart,
) -> ApiResult<Json<projects::Project>> {
    store_of(&st)?;
    let (name, settings, frames) = read_project_upload(mp).await?;
    let owner = owner_of(&who);
    let st2 = st.clone();
    let p = tokio::task::spawn_blocking(move || {
        st2.projects.as_ref().expect("checked above").save(&owner, Some(&id), &name, settings, frames)
    })
    .await
    .map_err(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "save failed"))?
    .map_err(project_err)?;
    Ok(Json(p))
}

async fn delete_project(
    State(st): State<Arc<AppState>>,
    Extension(who): Extension<Identity>,
    Path(id): Path<String>,
) -> ApiResult<StatusCode> {
    store_of(&st)?.delete(&owner_of(&who), &id).map_err(project_err)?;
    Ok(StatusCode::NO_CONTENT)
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

/* ---------- branding (brand colour + replacement icons) ---------- */

fn branding_of(st: &AppState) -> ApiResult<&branding::Branding> {
    st.branding
        .as_ref()
        .ok_or_else(|| err(StatusCode::NOT_FOUND, "branding needs user accounts (set JANIMATE_DATA_DIR)"))
}

fn brand_err(e: branding::BrandError) -> (StatusCode, String) {
    let code = match e {
        branding::BrandError::BadRequest(_) => StatusCode::BAD_REQUEST,
        branding::BrandError::NotFound => StatusCode::NOT_FOUND,
        branding::BrandError::Io(_) => StatusCode::INTERNAL_SERVER_ERROR,
    };
    (code, e.to_string())
}

/// What the page needs: the colours and a URL per replaced icon (with the version, so caches refresh).
fn brand_json(st: &AppState, b: &branding::Brand) -> serde_json::Value {
    let icons: serde_json::Map<String, serde_json::Value> = b
        .icons
        .iter()
        .map(|n| (n.clone(), serde_json::Value::String(format!("/api/branding/icons/{n}.svg?v={}", b.version))))
        .collect();
    serde_json::json!({
        "editable": st.branding.is_some(),
        "accent": b.accent,
        "accent_dark": b.accent_dark,
        "icons": icons,
        "logo": b.logo.as_ref().map(|k| format!("/api/branding/logo/logo.{k}?v={}", b.version)),
        "version": b.version,
    })
}

async fn get_branding(State(st): State<Arc<AppState>>) -> Response {
    let b = st.branding.as_ref().map(|b| b.get()).unwrap_or_default();
    let mut res = Json(brand_json(&st, &b)).into_response();
    res.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    res
}

async fn brand_icon(State(st): State<Arc<AppState>>, Path(file): Path<String>) -> ApiResult<Response> {
    let name = file.strip_suffix(".svg").unwrap_or(&file);
    let bytes = branding_of(&st)?.icon(name).ok_or_else(|| err(StatusCode::NOT_FOUND, "no such icon"))?;
    let mut h = HeaderMap::new();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_static("image/svg+xml"));
    // The URL carries ?v=<version>, so a long cache is safe.
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("public, max-age=31536000, immutable"));
    // Opened directly, an icon must never run anything on this site.
    h.insert(
        "content-security-policy",
        HeaderValue::from_static("default-src 'none'; style-src 'unsafe-inline'; sandbox"),
    );
    Ok((h, Body::from(bytes)).into_response())
}

async fn brand_logo(State(st): State<Arc<AppState>>, Path(_file): Path<String>) -> ApiResult<Response> {
    let (kind, bytes) = branding_of(&st)?.logo().ok_or_else(|| err(StatusCode::NOT_FOUND, "no logo"))?;
    let mut h = HeaderMap::new();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_static(branding::logo_mime(kind)));
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("public, max-age=31536000, immutable"));
    h.insert(
        "content-security-policy",
        HeaderValue::from_static("default-src 'none'; style-src 'unsafe-inline'; sandbox"),
    );
    h.insert("x-content-type-options", HeaderValue::from_static("nosniff"));
    Ok((h, Body::from(bytes)).into_response())
}

async fn set_brand_logo(
    State(st): State<Arc<AppState>>,
    Extension(who): Extension<Identity>,
    body: axum::body::Bytes,
) -> ApiResult<Json<serde_json::Value>> {
    require_admin(&who)?;
    let out = branding_of(&st)?.set_logo(&body).map_err(brand_err)?;
    Ok(Json(brand_json(&st, &out)))
}

async fn reset_brand_logo(
    State(st): State<Arc<AppState>>,
    Extension(who): Extension<Identity>,
) -> ApiResult<Json<serde_json::Value>> {
    require_admin(&who)?;
    let out = branding_of(&st)?.reset_logo().map_err(brand_err)?;
    Ok(Json(brand_json(&st, &out)))
}

#[derive(Deserialize)]
struct BrandColors {
    accent: Option<String>,
    accent_dark: Option<String>,
}

async fn set_brand_colors(
    State(st): State<Arc<AppState>>,
    Extension(who): Extension<Identity>,
    Json(b): Json<BrandColors>,
) -> ApiResult<Json<serde_json::Value>> {
    require_admin(&who)?;
    let out = branding_of(&st)?.set_colors(b.accent.as_deref(), b.accent_dark.as_deref()).map_err(brand_err)?;
    Ok(Json(brand_json(&st, &out)))
}

async fn reset_branding(
    State(st): State<Arc<AppState>>,
    Extension(who): Extension<Identity>,
) -> ApiResult<Json<serde_json::Value>> {
    require_admin(&who)?;
    let out = branding_of(&st)?.reset_all().map_err(brand_err)?;
    Ok(Json(brand_json(&st, &out)))
}

async fn set_brand_icon(
    State(st): State<Arc<AppState>>,
    Extension(who): Extension<Identity>,
    Path(name): Path<String>,
    body: axum::body::Bytes,
) -> ApiResult<Json<serde_json::Value>> {
    require_admin(&who)?;
    let out = branding_of(&st)?.set_icon(&name, &body).map_err(brand_err)?;
    Ok(Json(brand_json(&st, &out)))
}

async fn reset_brand_icon(
    State(st): State<Arc<AppState>>,
    Extension(who): Extension<Identity>,
    Path(name): Path<String>,
) -> ApiResult<Json<serde_json::Value>> {
    require_admin(&who)?;
    let out = branding_of(&st)?.reset_icon(&name).map_err(brand_err)?;
    Ok(Json(brand_json(&st, &out)))
}
