use clap::{Parser, Subcommand};
use janimate_core::{Dither, Format, InputFile, Settings};
use janimate_server::Config;
use std::io::IsTerminal;
use std::path::{Path, PathBuf};

#[derive(Parser)]
#[command(name = "janimate", version, about = "Image sequence → APNG, Lottie, dotLottie and animated WebP")]
struct Cli {
    #[command(subcommand)]
    cmd: Option<Cmd>,
}

#[derive(Subcommand)]
#[allow(clippy::large_enum_variant)]
enum Cmd {
    /// Run the web app + API (default). Configure with JANIMATE_* env vars.
    Serve {
        /// Listen address (overrides JANIMATE_ADDR).
        #[arg(long)]
        addr: Option<String>,
    },
    /// Exit 0 if the server answers on /healthz (used by the Docker HEALTHCHECK; no curl needed).
    Health {
        #[arg(long, default_value = "127.0.0.1:8080")]
        addr: String,
    },
    /// Encode a folder or list of frames from the command line.
    Render {
        /// A directory or image files (sorted naturally by file name).
        #[arg(required = true)]
        inputs: Vec<PathBuf>,
        /// mobile-tiny | balanced | high | lossless
        #[arg(long)]
        preset: Option<String>,
        #[arg(long)]
        fps: Option<f32>,
        #[arg(long)]
        quality: Option<u8>,
        #[arg(long)]
        effort: Option<u8>,
        #[arg(long)]
        width: Option<u32>,
        #[arg(long)]
        height: Option<u32>,
        #[arg(long = "target-kb")]
        target_kb: Option<u32>,
        /// Extra sizes as multipliers of the main size, comma list, e.g. 0.667,0.333 (adds @2x/@1x from @3x).
        #[arg(long)]
        sizes: Option<String>,
        /// none | ordered
        #[arg(long)]
        dither: Option<String>,
        /// Comma list: apng,webp,lottie,dotlottie
        #[arg(long)]
        formats: Option<String>,
        /// Flatten onto this colour, e.g. #ffffff
        #[arg(long)]
        background: Option<String>,
        #[arg(long)]
        loops: Option<u32>,
        #[arg(long)]
        name: Option<String>,
        /// Output directory.
        #[arg(long, short, default_value = ".")]
        out: PathBuf,
        /// Full settings JSON (applied before the flags above).
        #[arg(long)]
        settings: Option<PathBuf>,
        /// Print the report as JSON on stdout instead of a table.
        #[arg(long)]
        json: bool,
    },
    /// Manage sign-in accounts in JANIMATE_DATA_DIR/users.json (works while the server runs).
    User {
        #[command(subcommand)]
        action: UserCmd,
        /// Folder with users.json (default: JANIMATE_DATA_DIR).
        #[arg(long, global = true)]
        data_dir: Option<PathBuf>,
    },
}

#[derive(Subcommand)]
enum UserCmd {
    /// List accounts.
    List,
    /// Add an account. Password from JANIMATE_NEW_PASSWORD or the first line of stdin.
    Add {
        username: String,
        /// Make this account an admin (can open the Users dashboard).
        #[arg(long)]
        admin: bool,
    },
    /// Set a new password (and re-enable the account). Password as for `add`.
    Passwd { username: String },
}

fn read_new_password() -> anyhow::Result<String> {
    if let Ok(pw) = janimate_server::env_var("NEW_PASSWORD") {
        if !pw.is_empty() {
            return Ok(pw);
        }
    }
    if std::io::stdin().is_terminal() {
        eprint!("New password (shown while typing): ");
    }
    let mut line = String::new();
    std::io::stdin().read_line(&mut line)?;
    Ok(line.trim_end_matches(['\r', '\n']).to_string())
}

fn user_cmd(action: UserCmd, data_dir: Option<PathBuf>) -> anyhow::Result<()> {
    use janimate_server::accounts::{check_password, hash_password, new_user, normalize_username, Role, UserFile};
    let dir = data_dir
        .or_else(|| janimate_server::env_var("DATA_DIR").ok().map(Into::into))
        .ok_or_else(|| anyhow::anyhow!("set JANIMATE_DATA_DIR or pass --data-dir"))?;
    let file = UserFile::new(dir);
    let mut users = file.load().map_err(|e| anyhow::anyhow!("{e}"))?;
    match action {
        UserCmd::List => {
            for u in &users {
                let role = if u.role == Role::Admin { "admin" } else { "user" };
                let state = if u.pending {
                    " (waiting for approval)"
                } else if u.disabled {
                    " (disabled)"
                } else {
                    ""
                };
                println!("{:<32} {role}{state}  jobs={}", u.username, u.jobs);
            }
            if users.is_empty() {
                println!("no accounts in {}", file.path().display());
            }
            return Ok(());
        }
        UserCmd::Add { username, admin } => {
            let name = normalize_username(&username).map_err(|e| anyhow::anyhow!("{e}"))?;
            anyhow::ensure!(!users.iter().any(|u| u.username == name), "the username {name} is taken");
            let role = if admin { Role::Admin } else { Role::User };
            users.push(new_user(&name, &read_new_password()?, role).map_err(|e| anyhow::anyhow!("{e}"))?);
            eprintln!("added {name}");
        }
        UserCmd::Passwd { username } => {
            let name = normalize_username(&username).map_err(|e| anyhow::anyhow!("{e}"))?;
            let pw = read_new_password()?;
            check_password(&pw).map_err(|e| anyhow::anyhow!("{e}"))?;
            let u = users.iter_mut().find(|u| u.username == name).ok_or_else(|| anyhow::anyhow!("no user {name}"))?;
            u.password_hash = hash_password(&pw).map_err(|e| anyhow::anyhow!("{e}"))?;
            u.disabled = false;
            eprintln!("password changed for {name}");
        }
    }
    file.save(&users).map_err(|e| anyhow::anyhow!("{e}"))
}

const EXTS: &[&str] = &[
    "png", "jpg", "jpeg", "gif", "webp", "bmp", "tif", "tiff", "ico", "tga", "qoi", "pnm", "ppm", "pgm", "pbm", "pam",
    "svg",
];

fn collect(inputs: &[PathBuf]) -> anyhow::Result<Vec<PathBuf>> {
    let mut files = Vec::new();
    for p in inputs {
        if p.is_dir() {
            for e in std::fs::read_dir(p)? {
                let path = e?.path();
                let ok = path
                    .extension()
                    .and_then(|e| e.to_str())
                    .is_some_and(|e| EXTS.contains(&e.to_ascii_lowercase().as_str()));
                if path.is_file() && ok {
                    files.push(path);
                }
            }
        } else {
            files.push(p.clone());
        }
    }
    files.sort_by(|a, b| natord::compare(&name_of(a), &name_of(b)));
    Ok(files)
}

fn name_of(p: &Path) -> String {
    p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
}

fn main() -> anyhow::Result<()> {
    let cli = Cli::parse();
    match cli.cmd.unwrap_or(Cmd::Serve { addr: None }) {
        Cmd::Serve { addr } => {
            let mut cfg = Config::from_env();
            if let Some(a) = addr {
                cfg.addr = a;
            }
            let rt = tokio::runtime::Runtime::new()?;
            let served = rt.block_on(async {
                let listener = tokio::net::TcpListener::bind(&cfg.addr).await?;
                eprintln!(
                    "janimate {} listening on http://{} (max_jobs={}, max_upload={} MB, ttl={} min, token={}, accounts={})",
                    janimate_server::VERSION,
                    listener.local_addr()?,
                    cfg.max_jobs,
                    cfg.max_upload_mb,
                    cfg.ttl_min,
                    cfg.token.is_some(),
                    cfg.data_dir.as_ref().map(|d| d.display().to_string()).unwrap_or_else(|| "off".into())
                );
                janimate_server::serve(cfg, listener).await
            });
            // Open requests are finished by now; do not wait for exports nobody can fetch any more.
            rt.shutdown_timeout(std::time::Duration::from_secs(1));
            served
        }
        Cmd::User { action, data_dir } => user_cmd(action, data_dir),
        Cmd::Health { addr } => {
            use std::io::{Read, Write};
            let mut s = std::net::TcpStream::connect(&addr)?;
            s.set_read_timeout(Some(std::time::Duration::from_secs(3)))?;
            write!(s, "GET /healthz HTTP/1.0\r\nHost: {addr}\r\n\r\n")?;
            let mut buf = String::new();
            let _ = s.read_to_string(&mut buf);
            if buf.starts_with("HTTP/1.0 200") || buf.starts_with("HTTP/1.1 200") {
                Ok(())
            } else {
                anyhow::bail!("unhealthy: {}", buf.lines().next().unwrap_or("no response"))
            }
        }
        Cmd::Render {
            inputs,
            preset,
            fps,
            quality,
            effort,
            width,
            height,
            target_kb,
            sizes,
            dither,
            formats,
            background,
            loops,
            name,
            out,
            settings,
            json,
        } => {
            let mut s = match &preset {
                Some(p) => Settings::preset(p).ok_or_else(|| anyhow::anyhow!("unknown preset {p}"))?,
                None => Settings::default(),
            };
            if let Some(path) = settings {
                s = serde_json::from_slice(&std::fs::read(path)?)?;
            }
            if let Some(v) = fps {
                s.fps = v;
            }
            if let Some(v) = quality {
                s.quality = v;
            }
            if let Some(v) = effort {
                s.effort = v;
            }
            if width.is_some() {
                s.width = width;
            }
            if height.is_some() {
                s.height = height;
            }
            if target_kb.is_some() {
                s.target_kb = target_kb;
            }
            if let Some(v) = sizes {
                s.sizes = v
                    .split(',')
                    .map(|x| x.trim().trim_end_matches(['x', '×']).parse::<f32>())
                    .collect::<Result<_, _>>()
                    .map_err(|e| anyhow::anyhow!("bad --sizes (use numbers like 0.5,0.25): {e}"))?;
            }
            if let Some(v) = loops {
                s.loop_count = v;
            }
            if background.is_some() {
                s.background = background;
            }
            if let Some(d) = dither {
                s.dither = match d.as_str() {
                    "none" => Dither::None,
                    _ => Dither::Ordered,
                };
            }
            if let Some(f) = formats {
                s.formats = f
                    .split(',')
                    .map(|x| serde_json::from_value::<Format>(serde_json::Value::String(x.trim().to_ascii_lowercase())))
                    .collect::<Result<_, _>>()
                    .map_err(|e| anyhow::anyhow!("bad --formats: {e}"))?;
            }
            let paths = collect(&inputs)?;
            if paths.is_empty() {
                anyhow::bail!("no input images found");
            }
            if let Some(n) = name {
                s.name = n;
            } else if s.name == "animation" {
                if let Some(first) = inputs.first() {
                    s.name = first.file_stem().map(|x| x.to_string_lossy().into_owned()).unwrap_or(s.name);
                }
            }
            let files = paths
                .iter()
                .map(|p| Ok(InputFile::new(name_of(p), std::fs::read(p)?)))
                .collect::<anyhow::Result<Vec<_>>>()?;
            let tty = std::io::stderr().is_terminal();
            let progress = move |p: f32, stage: &str| {
                if tty {
                    eprint!("\r{:>3.0}%  {stage:<20}", p * 100.0);
                }
            };
            let report = janimate_core::render(&files, &s, &progress)?;
            if tty {
                eprintln!();
            }
            std::fs::create_dir_all(&out)?;
            let src = report.stats.source_bytes as f64;
            for o in &report.outputs {
                std::fs::write(out.join(&o.name), &o.bytes)?;
            }
            if json {
                println!("{}", serde_json::to_string_pretty(&report)?);
                return Ok(());
            }
            println!(
                "{} frames ({} unique) {}x{}, source {:.1} KB, {} ms",
                report.stats.frames_in,
                report.stats.frames_unique,
                report.stats.width,
                report.stats.height,
                src / 1024.0,
                report.stats.total_ms
            );
            for o in &report.outputs {
                let path = out.join(&o.name);
                println!(
                    "  {:<28} {:>9.1} KB  {:>5.1}% of source  q{:<3} {:>6} ms  {}",
                    path.display(),
                    o.size as f64 / 1024.0,
                    o.size as f64 * 100.0 / src.max(1.0),
                    o.quality,
                    o.encode_ms,
                    o.note.clone().unwrap_or_default()
                );
            }
            for w in &report.warnings {
                eprintln!("warning: {w}");
            }
            Ok(())
        }
    }
}
