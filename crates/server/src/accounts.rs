//! User accounts: a small JSON user store, Argon2id password hashes and cookie sessions.
//!
//! Accounts are switched on by giving the server a data folder (`FRAMECRAFT_DATA_DIR`). Users live in
//! `<data dir>/users.json`; sessions live in memory (a restart signs everyone out). Without a data folder the
//! server behaves exactly as before: open, or protected by the shared `FRAMECRAFT_TOKEN`.

use argon2::password_hash::{PasswordHasher, PasswordVerifier};
use argon2::Argon2;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

pub const SESSION_COOKIE: &str = "fc_session";
pub const SESSION_DAYS: u64 = 7;
pub const MIN_PASSWORD: usize = 8;
const MAX_FAILS: u32 = 5;
const LOCKOUT: Duration = Duration::from_secs(5 * 60);
/// At most this many sign-ups may wait for approval at once, so the user file cannot be flooded.
pub const MAX_PENDING: usize = 50;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    Admin,
    User,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct User {
    pub id: String,
    pub username: String,
    pub role: Role,
    pub password_hash: String,
    #[serde(default)]
    pub disabled: bool,
    /// Signed up on their own and not yet approved by an admin: cannot sign in.
    #[serde(default)]
    pub pending: bool,
    pub created: u64,
    #[serde(default)]
    pub last_login: Option<u64>,
    #[serde(default)]
    pub jobs: u64,
}

/// What the API shows about a user (never the hash).
#[derive(Debug, Clone, Serialize)]
pub struct UserView {
    pub id: String,
    pub username: String,
    pub role: Role,
    pub disabled: bool,
    pub pending: bool,
    pub created: u64,
    pub last_login: Option<u64>,
    pub jobs: u64,
    pub sessions: usize,
}

#[derive(Debug, Clone)]
struct Session {
    user_id: String,
    expires: Instant,
}

#[derive(Debug)]
pub enum AccountError {
    BadRequest(String),
    NotFound,
    Conflict(String),
    Locked,
    BadLogin,
    /// Right password, but an admin has not approved the account yet.
    Pending,
    Io(String),
}

impl std::fmt::Display for AccountError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            AccountError::BadRequest(m) | AccountError::Conflict(m) | AccountError::Io(m) => f.write_str(m),
            AccountError::NotFound => f.write_str("user not found"),
            AccountError::Locked => f.write_str("too many wrong passwords, try again in 5 minutes"),
            AccountError::BadLogin => f.write_str("wrong username or password"),
            AccountError::Pending => f.write_str("your account is waiting for an admin to approve it"),
        }
    }
}

pub fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

pub fn hash_password(pw: &str) -> Result<String, AccountError> {
    Argon2::default()
        .hash_password(pw.as_bytes())
        .map(|h| h.to_string())
        .map_err(|e| AccountError::Io(format!("could not hash password: {e}")))
}

pub fn verify_password(pw: &str, hash: &str) -> bool {
    Argon2::default().verify_password(pw.as_bytes(), hash).is_ok()
}

pub fn normalize_username(name: &str) -> Result<String, AccountError> {
    let n = name.trim().to_lowercase();
    let ok_chars = n.chars().all(|c| c.is_ascii_alphanumeric() || "._@-".contains(c));
    if !(2..=64).contains(&n.len()) || !ok_chars {
        return Err(AccountError::BadRequest("username: 2–64 characters, letters, digits and . _ @ - only".into()));
    }
    Ok(n)
}

pub fn check_password(pw: &str) -> Result<(), AccountError> {
    if pw.chars().count() < MIN_PASSWORD || pw.len() > 256 {
        return Err(AccountError::BadRequest(format!("password: at least {MIN_PASSWORD} characters")));
    }
    Ok(())
}

fn new_token() -> String {
    format!("{}{}", uuid::Uuid::new_v4().simple(), uuid::Uuid::new_v4().simple())
}

/// Load and save `users.json`. Re-reads the file when it changed on disk (e.g. after `framecraft user …`).
pub struct UserFile {
    path: PathBuf,
}

impl UserFile {
    pub fn new(dir: impl Into<PathBuf>) -> Self {
        UserFile { path: dir.into().join("users.json") }
    }
    pub fn path(&self) -> &std::path::Path {
        &self.path
    }
    fn mtime(&self) -> Option<SystemTime> {
        std::fs::metadata(&self.path).and_then(|m| m.modified()).ok()
    }
    pub fn load(&self) -> Result<Vec<User>, AccountError> {
        match std::fs::read(&self.path) {
            Ok(b) => serde_json::from_slice(&b)
                .map_err(|e| AccountError::Io(format!("{} is not valid: {e}", self.path.display()))),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
            Err(e) => Err(AccountError::Io(format!("cannot read {}: {e}", self.path.display()))),
        }
    }
    pub fn save(&self, users: &[User]) -> Result<(), AccountError> {
        let io = |e: std::io::Error| AccountError::Io(format!("cannot write {}: {e}", self.path.display()));
        if let Some(dir) = self.path.parent() {
            std::fs::create_dir_all(dir).map_err(io)?;
        }
        let tmp = self.path.with_extension("json.tmp");
        let body = serde_json::to_vec_pretty(users).map_err(|e| AccountError::Io(e.to_string()))?;
        std::fs::write(&tmp, body).map_err(io)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600));
        }
        std::fs::rename(&tmp, &self.path).map_err(io)
    }
}

pub fn new_user(username: &str, password: &str, role: Role) -> Result<User, AccountError> {
    check_password(password)?;
    Ok(User {
        id: uuid::Uuid::new_v4().simple().to_string(),
        username: normalize_username(username)?,
        role,
        password_hash: hash_password(password)?,
        disabled: false,
        pending: false,
        created: now(),
        last_login: None,
        jobs: 0,
    })
}

fn active_admins(users: &[User]) -> usize {
    users.iter().filter(|u| u.role == Role::Admin && !u.disabled && !u.pending).count()
}

pub struct Accounts {
    file: UserFile,
    users: Mutex<(Vec<User>, Option<SystemTime>)>,
    sessions: Mutex<HashMap<String, Session>>,
    fails: Mutex<HashMap<String, (u32, Instant)>>,
    dummy_hash: String,
}

/// Changes an admin can make to a user.
#[derive(Debug, Default, Deserialize)]
pub struct UserPatch {
    pub role: Option<Role>,
    pub disabled: Option<bool>,
    pub password: Option<String>,
    /// `false` approves a sign-up. (Setting it back to `true` is refused.)
    pub pending: Option<bool>,
}

impl Accounts {
    /// Open the store; create the first admin from `admin` (username, password) when there are no users yet.
    pub fn open(dir: PathBuf, admin: Option<(String, String)>) -> Result<Accounts, AccountError> {
        let file = UserFile::new(dir);
        let mut users = file.load()?;
        if users.is_empty() {
            if let Some((name, pw)) = admin {
                users.push(new_user(&name, &pw, Role::Admin)?);
                file.save(&users)?;
            }
        }
        let mtime = file.mtime();
        Ok(Accounts {
            file,
            users: Mutex::new((users, mtime)),
            sessions: Mutex::new(HashMap::new()),
            fails: Mutex::new(HashMap::new()),
            dummy_hash: hash_password(&new_token())?,
        })
    }

    /// Run `f` on the current user list (reloaded if the file changed). If `f` returns `Ok(true)` the list is saved.
    fn with_users<T>(
        &self,
        f: impl FnOnce(&mut Vec<User>) -> Result<(T, bool), AccountError>,
    ) -> Result<T, AccountError> {
        let mut g = self.users.lock().unwrap();
        let disk = self.file.mtime();
        if disk.is_some() && disk != g.1 {
            if let Ok(fresh) = self.file.load() {
                g.0 = fresh;
            }
            g.1 = disk;
        }
        let mut list = g.0.clone();
        let (out, changed) = f(&mut list)?;
        if changed {
            self.file.save(&list)?;
            g.0 = list;
            g.1 = self.file.mtime();
        }
        Ok(out)
    }

    pub fn is_empty(&self) -> bool {
        self.with_users(|u| Ok((u.is_empty(), false))).unwrap_or(true)
    }

    fn view(&self, u: &User) -> UserView {
        let sessions = self.sessions.lock().unwrap();
        let now = Instant::now();
        UserView {
            id: u.id.clone(),
            username: u.username.clone(),
            role: u.role,
            disabled: u.disabled,
            pending: u.pending,
            created: u.created,
            last_login: u.last_login,
            jobs: u.jobs,
            sessions: sessions.values().filter(|s| s.user_id == u.id && s.expires > now).count(),
        }
    }

    /// Check a password and open a session. Returns (session token, user).
    pub fn login(&self, username: &str, password: &str) -> Result<(String, UserView), AccountError> {
        let key = username.trim().to_lowercase();
        {
            let mut fails = self.fails.lock().unwrap();
            fails.retain(|_, (_, t)| t.elapsed() < LOCKOUT);
            if fails.get(&key).is_some_and(|(n, _)| *n >= MAX_FAILS) {
                return Err(AccountError::Locked);
            }
        }
        let found = self.with_users(|u| Ok((u.iter().find(|x| x.username == key).cloned(), false)))?;
        // Verify against a dummy hash when the user does not exist, so timing does not reveal usernames.
        let ok = match &found {
            Some(u) => verify_password(password, &u.password_hash) && !u.disabled,
            None => {
                let _ = verify_password(password, &self.dummy_hash);
                false
            }
        };
        if !ok {
            let mut fails = self.fails.lock().unwrap();
            if fails.len() > 10_000 {
                // Someone is trying many usernames: forget the oldest half rather than grow without limit.
                let mut ages: Vec<_> = fails.iter().map(|(k, (_, t))| (*t, k.clone())).collect();
                ages.sort();
                for (_, k) in ages.into_iter().take(5_000) {
                    fails.remove(&k);
                }
            }
            let e = fails.entry(key).or_insert((0, Instant::now()));
            e.0 += 1;
            e.1 = Instant::now();
            return Err(AccountError::BadLogin);
        }
        self.fails.lock().unwrap().remove(&key);
        let user = found.expect("checked above");
        if user.pending {
            return Err(AccountError::Pending);
        }
        let id = user.id.clone();
        let user = self.with_users(|u| {
            let x = u.iter_mut().find(|x| x.id == id).ok_or(AccountError::NotFound)?;
            x.last_login = Some(now());
            Ok((x.clone(), true))
        })?;
        let token = new_token();
        let mut sessions = self.sessions.lock().unwrap();
        let now_i = Instant::now();
        sessions.retain(|_, s| s.expires > now_i);
        sessions.insert(
            token.clone(),
            Session { user_id: user.id.clone(), expires: now_i + Duration::from_secs(SESSION_DAYS * 86400) },
        );
        drop(sessions);
        Ok((token, self.view(&user)))
    }

    pub fn logout(&self, token: &str) {
        self.sessions.lock().unwrap().remove(token);
    }

    /// The signed-in, enabled user behind a session token.
    pub fn session_user(&self, token: &str) -> Option<UserView> {
        let user_id = {
            let sessions = self.sessions.lock().unwrap();
            let s = sessions.get(token)?;
            if s.expires <= Instant::now() {
                return None;
            }
            s.user_id.clone()
        };
        let user = self.with_users(|u| Ok((u.iter().find(|x| x.id == user_id).cloned(), false))).ok()??;
        if user.disabled || user.pending {
            return None;
        }
        Some(self.view(&user))
    }

    fn end_sessions_of(&self, user_id: &str, keep: Option<&str>) {
        self.sessions.lock().unwrap().retain(|t, s| s.user_id != user_id || Some(t.as_str()) == keep);
    }

    pub fn active_sessions(&self) -> usize {
        let now = Instant::now();
        self.sessions.lock().unwrap().values().filter(|s| s.expires > now).count()
    }

    pub fn list(&self) -> Vec<UserView> {
        let users = self.with_users(|u| Ok((u.clone(), false))).unwrap_or_default();
        users.iter().map(|u| self.view(u)).collect()
    }

    pub fn create(&self, username: &str, password: &str, role: Role) -> Result<UserView, AccountError> {
        let user = new_user(username, password, role)?;
        let user = self.with_users(|u| {
            if u.iter().any(|x| x.username == user.username) {
                return Err(AccountError::Conflict(format!("the username {} is taken", user.username)));
            }
            u.push(user.clone());
            Ok((user, true))
        })?;
        Ok(self.view(&user))
    }

    /// Self sign-up: a normal user that cannot sign in until an admin approves it.
    pub fn register(&self, username: &str, password: &str) -> Result<UserView, AccountError> {
        let mut user = new_user(username, password, Role::User)?;
        user.pending = true;
        let user = self.with_users(|u| {
            if u.iter().any(|x| x.username == user.username) {
                return Err(AccountError::Conflict(format!("the username {} is taken", user.username)));
            }
            if u.iter().filter(|x| x.pending).count() >= MAX_PENDING {
                return Err(AccountError::Conflict(
                    "too many sign-ups are waiting for approval, try again later".into(),
                ));
            }
            u.push(user.clone());
            Ok((user, true))
        })?;
        Ok(self.view(&user))
    }

    /// Admin edit. `acting` is the admin's own id: they cannot disable or demote themselves.
    pub fn update(&self, id: &str, patch: UserPatch, acting: Option<&str>) -> Result<UserView, AccountError> {
        let hash = match &patch.password {
            Some(pw) => {
                check_password(pw)?;
                Some(hash_password(pw)?)
            }
            None => None,
        };
        let user = self.with_users(|u| {
            let i = u.iter().position(|x| x.id == id).ok_or(AccountError::NotFound)?;
            let own = acting == Some(id);
            if own && (patch.disabled == Some(true) || patch.role == Some(Role::User)) {
                return Err(AccountError::Conflict("you cannot disable or demote your own account".into()));
            }
            if let Some(r) = patch.role {
                u[i].role = r;
            }
            if let Some(d) = patch.disabled {
                u[i].disabled = d;
            }
            match patch.pending {
                Some(false) => u[i].pending = false,
                Some(true) if !u[i].pending => {
                    return Err(AccountError::BadRequest("an approved account cannot be made pending again".into()))
                }
                _ => {}
            }
            if let Some(h) = &hash {
                u[i].password_hash = h.clone();
            }
            if active_admins(u) == 0 {
                return Err(AccountError::Conflict("keep at least one active admin".into()));
            }
            Ok((u[i].clone(), true))
        })?;
        if user.disabled || hash.is_some() {
            self.end_sessions_of(&user.id, None);
        }
        Ok(self.view(&user))
    }

    pub fn delete(&self, id: &str, acting: Option<&str>) -> Result<(), AccountError> {
        if acting == Some(id) {
            return Err(AccountError::Conflict("you cannot delete your own account".into()));
        }
        self.with_users(|u| {
            let before = u.len();
            u.retain(|x| x.id != id);
            if u.len() == before {
                return Err(AccountError::NotFound);
            }
            if active_admins(u) == 0 {
                return Err(AccountError::Conflict("keep at least one active admin".into()));
            }
            Ok(((), true))
        })?;
        self.end_sessions_of(id, None);
        Ok(())
    }

    /// Change your own password (needs the current one). Other sessions of this user are signed out.
    pub fn change_password(&self, id: &str, current: &str, new: &str, keep: &str) -> Result<(), AccountError> {
        check_password(new)?;
        let hash = hash_password(new)?;
        self.with_users(|u| {
            let x = u.iter_mut().find(|x| x.id == id).ok_or(AccountError::NotFound)?;
            if !verify_password(current, &x.password_hash) {
                return Err(AccountError::BadRequest("the current password is wrong".into()));
            }
            x.password_hash = hash;
            Ok(((), true))
        })?;
        self.end_sessions_of(id, Some(keep));
        Ok(())
    }

    pub fn count_job(&self, id: &str) {
        let _ = self.with_users(|u| {
            if let Some(x) = u.iter_mut().find(|x| x.id == id) {
                x.jobs += 1;
                return Ok(((), true));
            }
            Ok(((), false))
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hash_roundtrip_and_rules() {
        let h = hash_password("correct horse").unwrap();
        assert!(h.starts_with("$argon2id$"));
        assert!(verify_password("correct horse", &h));
        assert!(!verify_password("wrong horse", &h));
        assert!(normalize_username(" Tola ").unwrap() == "tola");
        assert!(normalize_username("a b").is_err());
        assert!(check_password("short").is_err());
    }
}
