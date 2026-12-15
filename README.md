# janimate

Turn an image sequence into small **APNG**, **animated WebP**, **Lottie JSON** and **dotLottie (.lottie)**
files for mobile apps and the web. One Rust binary gives you a web app (installable PWA), an HTTP API and a
CLI; a Tauri 2 shell packages the same thing as a desktop and Android app (iOS needs an Apple Developer account).

![Desktop UI](docs/screenshots/desktop-1360-2-generated-dotlottie.png)

janimate was called FrameCraft until December 2026. Old `FRAMECRAFT_*` settings still work (see
[Renamed from FrameCraft](docs/DEPLOY.md#renamed-from-framecraft)).

**Installing?** Step-by-step guides for Mac, Windows, Linux, a VPS and Dokploy: **[INSTALL.md](INSTALL.md)**.

## Quick start
```bash
# needs Rust 1.88+ and a C compiler (libwebp is compiled from source)
cargo run --release -p janimate-server -- serve          # open http://localhost:8080

# CLI: folder (natural filename order) → outputs
cargo run --release -p janimate-server -- render ./frames \
  --preset balanced --fps 24 --formats apng,webp,dotlottie,lottie --out ./out
#   other flags: --quality 1-100 --effort 1-3 --width --height --target-kb --dither none|ordered
#                --background '#fff' --loops --name --settings settings.json --json

docker compose up -d                                       # or the Docker image
```

## What it does
- **Inputs:** PNG, JPG, GIF, WebP, APNG, BMP, TIFF, ICO, TGA, QOI, PNM and SVG. SVG is rendered
  directly at the output size by resvg; only `data:` hrefs are allowed (no files, no network). Animated
  GIF, WebP and APNG inputs are expanded into frames, keeping each frame's delay at the chosen fps.
- **Several sizes in one go:** `sizes` (UI: "Also export at", CLI: `--sizes 0.6667,0.3333`) adds every format
  at extra multiples of the main size, e.g. @3x → @2x + @1x; files get a `-{w}x{h}` suffix.
- **Resize/fit:** Lanczos3 with premultiplied alpha; contain / cover / stretch; flatten onto a colour;
  reverse; ping-pong; merge duplicate frames.
- **APNG:** hand-written muxer: changed-rectangle frames, per-frame OVER vs SOURCE, per-frame dispose op
  (NONE / BACKGROUND / PREVIOUS), RGB colour-key transparency for opaque clips, global palette (NeuQuant,
  transparent index 0, ordered dither) or true-colour (whichever is smaller), 1/2/4/8-bit packing, adaptive
  filters, Zopfli at max effort with a ~8 s budget, drift-free delays.
- **Animated WebP:** libwebp WebPAnimEncoder with `allow_mixed` and `minimize_size`.
- **Lottie / dotLottie v2:** image layers, identical frames share assets, base + patch layers for opaque
  clips, per-asset codec Auto/PNG/WebP/JPEG.
- **Quality:** 1–100 (100 = pixel-exact lossless), effort 1–3, optional target size in KB (quality is
  binary-searched). Hard rule: a lossy file is never shipped if the lossless one is smaller.
- **Web UI:** many project cards (batch/queue), folder drag-and-drop, thumbnail strip with reorder/replace/
  delete, preview player, output previews (incl. a vendored dotLottie player), presets, dark/light theme,
  PWA, "Generate all" with a worker pool, "Download all" as one zip, settings remembered.

## Results (real numbers, see [docs/knowledge/benchmarks.md](docs/knowledge/benchmarks.md))
| Clip | Source PNGs | APNG | WebP | dotLottie |
|---|---|---|---|---|
| Transparent bouncing ball, 48×256², balanced | 372 KB | 200 KB | 138 KB | 77 KB |
| Photo-like noisy scene, 36×320×240, balanced | 2685 KB | 83 KB | 82 KB | 37 KB |
| Same scene, lossless | 2685 KB | 188 KB | 126 KB | 90 KB |

Lossless APNG vs baselines: on the ball janimate (274 KB) beats Pillow `optimize=True` (312 KB) and
apngasm `-z1`/`-z2` (290/279 KB). On the noisy scene apngasm wins (162/156 KB vs 188 KB) — details and the
reason in the benchmarks file.

## API
`POST /api/jobs` (multipart `settings` JSON + ordered `frames`) → `{id}` · `GET /api/jobs/{id}` ·
`GET /api/jobs/{id}/files/{name}` · `GET /api/jobs/{id}/zip` · `GET /api/zip?ids=a,b` ·
`DELETE /api/jobs/{id}` · `DELETE /api/jobs/{id}/files/{name}` · `POST /api/jobs/{id}/discard` · `GET /api/info` · `GET /healthz`.
Saved projects: `GET|POST /api/projects` · `GET|POST|DELETE /api/projects/{id}` · `GET /api/projects/{id}/frames/{n}`. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

Env: `JANIMATE_ADDR` (0.0.0.0:8080), `JANIMATE_MAX_UPLOAD_MB` (200), `JANIMATE_MAX_JOBS` (2),
`JANIMATE_TTL_MIN` (60), `JANIMATE_TOKEN` (a password you make up; unset = open; set = Bearer header or `?token=`; see
[INSTALL.md](INSTALL.md#the-access-token-your-sites-password)), `JANIMATE_DATA_DIR` + `JANIMATE_ADMIN_PASSWORD`
(user accounts: sign-in page, Users dashboard, private jobs; see [docs/DEPLOY.md](docs/DEPLOY.md#user-accounts)).

Accounts API: `GET /api/me` · `POST /api/login` · `POST /api/logout` · `POST /api/me/password` ·
`POST /api/register` (sign-up, waits for approval; off with `JANIMATE_SIGNUP=0`) ·
admins: `GET|POST /api/users` · `PATCH|DELETE /api/users/{id}` (`{"pending": false}` approves a sign-up, DELETE rejects it).

## Deploy
Docker / compose, systemd + Caddy/nginx, Dokploy (incl. ARM64 Oracle Cloud), GHCR multi-arch images,
Tauri desktop installers, Tauri mobile, PWA: **[docs/DEPLOY.md](docs/DEPLOY.md)**.

## What was tested, and what was not
Tested here (Linux x86_64, Rust 1.97 and 1.100, Chrome headless), and the same suites run in GitHub CI:
- `cargo fmt --check`, `cargo clippy --all-targets -D warnings`, `cargo test`: 18 engine tests, 2 unit tests and 5 API tests (accounts, private saved projects, expiry)
  (pixel-exact lossless APNG, lossy PSNR > 30 dB, alpha kept, Zopfli ≤ fast path, Lottie/dotLottie
  structure, duplicate merging, target size, SVG works and blocks file/URL hrefs, garbage rejected,
  fractional-fps timing, reverse/ping-pong, WebP decodes, animated GIF/APNG inputs, max colours, exact
  flat colours after quantization, full API flow with token auth and zips).
- CLI smoke test (`tests/smoke/smoke_test.py`, 46 cases): every input format including animated GIF/WebP,
  odd inputs (1×1, 3000×2000, 16-bit and greyscale, all-transparent, mixed sizes), fit modes, flatten,
  fractional and extreme fps, target size, max colours, reverse/ping-pong, Lottie codecs, bad and
  truncated files; each output is decoded and checked.
- API smoke test (`tests/smoke/api_smoke.py`) against a real server: auth, limits (413 on oversize
  uploads), bad settings, job lifecycle, file/zip downloads, path traversal attempts.
- Playwright e2e (`tests/e2e/ui_test.py`) at 1360 px and 390 px: upload, reorder, generate 4 formats,
  preview, downloads, theme, settings persistence, 0 console errors; Chrome's `ImageDecoder` decodes the
  lossless APNG pixel-exact (48/48 frames).
- Extended UI test (`tests/e2e/ui_extended_test.py`): token dialog and 401 retry, keyboard file picker,
  accessible names, move/replace/delete/drag frames, sort/reverse, presets, advanced settings (flatten,
  ping-pong, width, target size), duplicate/collapse/remove card, decode errors, oversize-upload message,
  PWA service worker and offline shell.
- Accounts and projects test (`tests/e2e/accounts_test.py`): sign-in, Users dashboard, members only see
  their own work, saving and reopening a project, generated files deleted when the page is reloaded, phone layout.
- GitHub Actions: CI (all of the above) and the multi-arch (amd64 + arm64) Docker image build to GHCR pass.
- Benchmarks and baseline comparison (`scripts/bench.py`): numbers above are from real runs.
- Tauri desktop shell launched on Linux under Xvfb
  ([screenshot](docs/screenshots/tauri-linux-webkitgtk.png)). On GitHub Actions, `release-desktop.yml`
  builds the installers for macOS (Apple Silicon + Intel, unsigned without certificate secrets), Windows and
  Linux, and `mobile.yml` builds the Android APK/AAB and compiles the iOS side.

Not tested:
- Installing and running the desktop installers on real Mac/Windows machines; code signing and notarisation.
- Android/iOS apps on a device. iOS needs an Apple team id secret to build an .ipa; without it CI only
  compiles the Rust side for the simulator.
- systemd unit, Caddy/nginx configs and the Dokploy guide on a real server.
- Real phones, Safari/Firefox, screen readers, and PWA install on a device.
- Accounts and saved projects on a real HTTPS server. The 1 hour deletion was tested with a short TTL, not by waiting an hour.
- Cleanup when leaving the page uses `sendBeacon`; a browser that is killed sends nothing, so those files go at the 1 hour mark or on the next visit.

## Licence
MIT OR Apache-2.0. Dependencies are permissive (no `imagequant`). The vendored
`web/vendor/dotlottie-web` (0.83.2) is MIT.

## Working on it
Start with [AGENTS.md](AGENTS.md). Everything an assistant needs is in the repo (`.claude/`, `docs/`,
`prompts/`); `docs/PROJECT-KNOWLEDGE.md` is the single merged file for a Claude Project's knowledge.
