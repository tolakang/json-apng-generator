# Deploy

janimate is one binary (`janimate`) with the web UI embedded. Pick one way to run it.
For beginner step-by-step guides (fresh machine to working app) see **[INSTALL.md](../INSTALL.md)**.

## Renamed from FrameCraft
The app was called FrameCraft. Everything is now `janimate` (binary, Docker user, systemd unit, env vars), and
the old names keep working where it matters:
- Every `JANIMATE_*` variable falls back to the old `FRAMECRAFT_*` one, so an existing `.env`, compose file or
  systemd unit runs unchanged. Rename them when convenient.
- The data folder layout (`users.json`, `projects/`) did not change; point `JANIMATE_DATA_DIR` at the old folder.
- docker compose: the example volume is now `janimate-data`. If you already have `framecraft-data`, keep that
  name in your compose file so accounts and projects stay.
- systemd: the unit is `deploy/janimate.service` and runs as user `janimate`. Create that user, `chown` your data
  folder to it, then `systemctl disable --now framecraft && systemctl enable --now janimate`.
- Browsers keep their theme, settings and projects saved before the rename. The desktop app keeps its app id
  (`app.framecraft.desktop`) so installed copies update in place.

## Configuration (environment)
| Variable | Default | Meaning |
|---|---|---|
| `JANIMATE_ADDR` | `0.0.0.0:8080` | listen address |
| `JANIMATE_MAX_UPLOAD_MB` | `200` | max request body per job |
| `JANIMATE_MAX_JOBS` | `2` | jobs encoding at once (each job also uses all cores via rayon) |
| `JANIMATE_TTL_MIN` | `60` | generated files are deleted this many minutes after they finish (any job is gone after 24 h) |
| `JANIMATE_PROJECT_QUOTA_MB` | `500` | disk space each person may use for saved projects (needs `JANIMATE_DATA_DIR`) |
| `JANIMATE_TOKEN` | unset | a password you make up (e.g. `openssl rand -hex 24`); if set, the API needs `Authorization: Bearer <token>` or `?token=`, and the web page asks for it once per browser (with accounts on, the page asks for a sign-in instead and the token stays for scripts/CLI) |
| `JANIMATE_DATA_DIR` | unset | folder for `users.json`. Setting it turns on **user accounts**: a sign-in page, a Users dashboard for admins, and each person only sees their own jobs. In Docker use `/data` on a volume |
| `JANIMATE_ADMIN_USER` | `admin` | username of the first admin (only used when there are no users yet) |
| `JANIMATE_ADMIN_PASSWORD` | unset | password of the first admin, at least 8 characters. Only read when `users.json` has no users; change it later in the app |
| `JANIMATE_SIGNUP` | on | `0` hides "Create an account". When on, anyone can ask for an account; it cannot sign in until an admin approves it on the Users page (at most 50 waiting) |
| `JANIMATE_SECURE_COOKIE` | unset | `1` marks the sign-in cookie `Secure` even when the proxy does not send `X-Forwarded-Proto: https` |

### User accounts
Set `JANIMATE_DATA_DIR` (and `JANIMATE_ADMIN_PASSWORD` for the first admin) to get sign-in, sign-out and a
**Users** page (account menu → Manage users) where admins add people, make them admin, disable them, set a new
password or delete them. Passwords are stored as Argon2id hashes in `users.json` (mode 600). Sessions are an
HttpOnly, SameSite=Strict cookie valid for 7 days and kept in memory, so a restart signs everyone out.
Five wrong passwords lock that username for 5 minutes. Locked out? On the server run
`janimate user passwd NAME` (or `janimate user add NAME --admin`) with `JANIMATE_DATA_DIR` set; the password
is read from `JANIMATE_NEW_PASSWORD` or stdin. `janimate user list` shows accounts.

People can also **create their own account** from the sign-in page. It stays "Waiting for approval" until an
admin presses Approve (or Reject) on the Users page; the Users link shows how many are waiting. Turn this off
with `JANIMATE_SIGNUP=0` if only admins should add people.

**Branding** (needs `JANIMATE_DATA_DIR`): admins open **Branding** in the top bar to set the brand colour for
light and dark mode and to replace icons with their own SVGs. It is stored in `<data dir>/branding/`
(`branding.json` and `icons/<name>.svg`). Anyone may read it (`GET /api/branding`); only admins may change it.
Uploaded SVGs are at most 64 KB and are refused if they hold scripts, event handlers or outside links.
Back the folder up with the rest of the data folder.

**Saved projects** (needs `JANIMATE_DATA_DIR`) are kept in `<data dir>/projects/<person>/`: frames and settings
only, never generated files. Each person may use `JANIMATE_PROJECT_QUOTA_MB` (500). Without a data folder,
projects are saved in the browser instead. Generated files are deleted `JANIMATE_TTL_MIN` (60) minutes after they
finish, and at once when the page is closed without saving.

RAM: results are kept in memory. Budget roughly `max_jobs × decoded frames` (W×H×4 bytes × frames × ~3) plus
stored outputs. 2 GB is plenty for typical UI animations.

## 1. Docker / docker compose
```bash
docker build -t janimate .
docker run -d --name janimate -p 8080:8080 -e JANIMATE_TOKEN=change-me janimate
# or
docker compose up -d
```
The image is `debian:bookworm-slim`, runs as UID 10001, and has a `HEALTHCHECK` (`janimate health`).
Prebuilt multi-arch images (amd64 + arm64) are pushed by `.github/workflows/docker.yml` to
`ghcr.io/tolakang/json-apng-generator:latest` on every push to `main`. The package is private when the repo is
private: `docker login ghcr.io` with a PAT that has `read:packages`, or make the package public.

## 2. Plain VPS with systemd
```bash
cargo build --release -p janimate-server
sudo install -m755 target/release/janimate /usr/local/bin/
sudo useradd --system --no-create-home janimate
sudo cp deploy/janimate.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now janimate
```
Reverse proxy with TLS: `deploy/Caddyfile` (automatic HTTPS) or `deploy/nginx.conf` + certbot. Keep the
body-size limit equal to `JANIMATE_MAX_UPLOAD_MB`.

## 3. Dokploy (works on an ARM64 Oracle Cloud VPS)
1. Install Dokploy on the VPS (`curl -sSL https://dokploy.com/install.sh | sh`), open `http://<ip>:3000`.
   On Oracle Cloud also open ports 80/443 in the VCN security list **and** in the instance firewall
   (`sudo iptables -I INPUT -p tcp --dport 80 -j ACCEPT`, same for 443, then persist).
2. **Create Project → Create Service → Application.**
3. Source: GitHub → `tolakang/json-apng-generator`, branch `main` (connect the GitHub App in Dokploy settings first;
   private repo is fine).
   *Faster on small ARM boxes:* instead choose **Docker** source and image
   `ghcr.io/tolakang/json-apng-generator:latest` (built for arm64 by CI), with GHCR credentials under Registry.
4. Build type: **Dockerfile**, path `Dockerfile`, context `.`. (Building Rust on a 1-OCPU box takes a while;
   the 4-OCPU/24 GB Ampere free tier builds in a few minutes.)
5. **Environment:** `JANIMATE_TOKEN=<a password you make up, e.g. openssl rand -hex 24>`, `JANIMATE_MAX_JOBS=2`, `JANIMATE_MAX_UPLOAD_MB=200`.
6. **Domains:** add your domain, container port **8080**, HTTPS on (Let's Encrypt). Point an `A` record at the VPS.
7. Deploy. Check **Logs** for `janimate … listening on http://0.0.0.0:8080`, then open the domain.
8. **Watch paths** (GitHub source only): add the lines of `deploy/dokploy/watch-paths.txt` so only pushes that
   change the image redeploy. Keep the list equal to what the `Dockerfile` copies.
9. **Swarm settings:** health check, start-first updates with automatic rollback, 30 s stop grace period. Values and
   reasons: [INSTALL.md 5.5](../INSTALL.md#55-swarm-settings-both-ways); JSON (nanoseconds, like the fields in Dokploy 0.31; names from its
   API): `deploy/dokploy/swarm.json`. Keep **Replicas = 1**: sessions and jobs are in memory.

## 4. Desktop installers (Tauri 2)
`src-tauri/` starts the embedded server on `127.0.0.1:<random port>` and opens a webview to it.
```bash
cargo install tauri-cli --version "^2" --locked
cd src-tauri && cargo tauri icon app-icon.png && cargo tauri build
```
Linux needs `libwebkit2gtk-4.1-dev librsvg2-dev` (and `patchelf` for AppImage).
CI: push a tag `v*` → `.github/workflows/release-desktop.yml` builds macOS arm64 + x64 (.app/.dmg),
Windows (.msi + NSIS .exe) and Linux (.deb + .AppImage) into a **draft** GitHub release. Running it by hand
(**Run workflow**) uploads the same files as workflow artifacts instead. All four jobs passed on 2026-12-15;
the installers have not been installed on real machines yet.

Signing (optional, secrets in repo settings → Secrets → Actions):
- macOS: `APPLE_CERTIFICATE` (base64 .p12), `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`,
  notarisation `APPLE_ID`, `APPLE_PASSWORD` (app-specific), `APPLE_TEAM_ID`. Only the secrets that exist
  are passed to the build, so with none set the app is built unsigned (Gatekeeper warns).
- Windows: unsigned installers trigger SmartScreen; add a code-signing certificate via `tauri.conf.json`
  `bundle.windows.certificateThumbprint` or a signing command when you have one.

## 5. Mobile apps (Tauri 2 Android / iOS)
`.github/workflows/mobile.yml` (manual or on `v*` tags). Status on 2026-12-15: the Android job builds the
APK/AAB (unsigned without the keystore secrets); the iOS job, without an `APPLE_TEAM_ID` secret, only
compiles the Rust side for the simulator. Neither has been run on a real phone.
- Android: the runner's preinstalled SDK installs NDK 27; `NDK_HOME` is exported in that step.
  Without keystore secrets the job also uploads `janimate-test-signed.apk`, signed with a throwaway key
  so it can be sideloaded for testing.
- Android signing: create an upload key (`keytool -genkey -v -keystore upload.jks -alias upload -keyalg RSA
  -keysize 2048 -validity 10000`) and set `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`,
  `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`. You also need to wire `keystore.properties` into
  `gen/android/app/build.gradle.kts` once after `android init` (see Tauri's Android signing guide) and commit
  `src-tauri/gen/android`.
- iOS: needs an Apple Developer account; set `APPLE_TEAM_ID` (this switches the job to the full
  `ios init` + `ios build`) and an App Store Connect API key
  (`APPLE_API_ISSUER`, `APPLE_API_KEY`, `APPLE_API_KEY_PATH`). Run `cargo tauri ios init` once on a Mac and
  commit `src-tauri/gen/apple` for repeatable CI builds.
- The server runs inside the app process on 127.0.0.1; Android needs cleartext to localhost allowed
  (Tauri's generated network security config usually permits it; verify on a device).

## 6. PWA fallback
Open the web app on a phone and use **Add to Home Screen** / **Install app**. The service worker caches only
the shell (HTML/CSS/JS/icons); encoding still happens on the server, so the phone needs to reach it.

Sources: [Tauri 2 distribution](https://v2.tauri.app/distribute/),
[Tauri GitHub pipeline](https://v2.tauri.app/distribute/pipelines/github/),
[tauri-action](https://github.com/tauri-apps/tauri-action), [Dokploy docs](https://docs.dokploy.com/).
