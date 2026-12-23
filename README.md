# janimate

Turn an image sequence into small **APNG**, **animated WebP**, **Lottie JSON** and **dotLottie (.lottie)**
files for mobile apps and the web. One Rust binary gives you a web app (installable PWA), an HTTP API and a
CLI; a Tauri 2 shell packages the same thing as a desktop and Android app (iOS needs an Apple Developer account).

![Desktop UI](docs/screenshots/desktop-1360-2-generated-dotlottie.png)

More screens: [phone](docs/screenshots/mobile-390-2-generated-dotlottie.png) ·
[sign-in](docs/screenshots/sign-in.png) · [sign-up](docs/screenshots/phone-sign-up.png) ·
[Users page](docs/screenshots/users-pending.png) · [saved projects](docs/screenshots/projects.png) ·
[frame list view](docs/screenshots/frames-list.png) · [Branding page](docs/screenshots/desktop-branding.png).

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
- **Several sizes in one go:** pick which density your frames are (@1x–@4x) and tick the export sizes; every
  format is made at each size and named `name@2x.png`, `name@1x.webp`… (API: `sizes` multipliers +
  `base_density`; CLI: `--sizes 0.6667,0.3333`). Without a density, files get a `-{w}x{h}` suffix.
- **Pixel sizes** – besides scales, add an export size by width or height (`W90`, `H200`); the other side follows. @1x can be
  switched off as long as another size is on (API: `skip_main`).
- **Resize/fit:** Lanczos3 with premultiplied alpha; contain / cover / stretch; flatten onto a colour;
  reverse; ping-pong; merge duplicate frames.
- **APNG:** hand-written muxer: changed-rectangle frames, per-frame OVER vs SOURCE, per-frame dispose op
  (NONE / BACKGROUND / PREVIOUS), RGB colour-key transparency for opaque clips, global palette (NeuQuant refined
  with k-means, transparent index 0, dither only on smooth gradients) or true-colour (whichever is smaller), 1/2/4/8-bit packing, adaptive
  filters, Zopfli at max effort with a ~8 s budget, drift-free delays.
- **Animated WebP:** libwebp WebPAnimEncoder with `allow_mixed` and `minimize_size`; sharp colour edges (`use_sharp_yuv`) always on.
- **Lottie / dotLottie v2:** pictures stored sharper than the canvas (3× by default, 4× when lossless, up to
  the source with **Full**; API: `lottie_detail`), image layers, identical frames share assets, base + patch layers for opaque
  clips, per-asset codec Auto/PNG/WebP/JPEG (Auto takes a sharper picture when it costs at most 1.5× the smallest).
- **Quality:** 1–100 (100 = pixel-exact lossless), effort 1–3, optional target size in KB (quality is
  binary-searched). Hard rule: a lossy file is never shipped if the lossless one is smaller.
- **Web UI:** each animation is a card in three parts: **Frames & preview** (frame tiles with a ⋮ menu for
  preview/replace/delete, drag to reorder, an Add frame tile, and the player beside them on desktop or above
  them on phones), **Outputs** (Formats, Dimensions & scaling, Playback, Compression & file size, Advanced
  options) and **Generated files** (play, download or delete each file, Delete all, Download all as one zip).
  The drop box shows only while a card has no frames. The Export button says "Exporting…" while it runs and
  "Export again" afterwards; Cancel shows only during an export. Select picks several frames to delete at once,
  Replace frames loads another folder or files and keeps every setting (both can be undone), and Copy settings /
  Paste settings carry the export settings to other cards. Output previews include a vendored dotLottie
  player; dark/light theme, PWA, settings remembered.
- **Saved projects:** a card's Save button keeps its frames and settings (never the generated files). On a
  server with a data folder they are saved per person on the server; otherwise in the browser.
- **Generated files are temporary:** deleted 1 hour after they finish (`JANIMATE_TTL_MIN`), and at once when
  the page is closed or reloaded without saving. Each card shows when its files will go.
- **Accounts (optional):** sign-in page, account menu, an admin **Users** page (add, disable, roles, reset
  password, delete), and self sign-up that an admin must approve. Each person only sees their own work.
- **Branding (with accounts):** an admin **Branding** page sets the brand colour (light and dark mode) and
  replaces any of the app's icons with an uploaded SVG. Icons are drawn as one-colour CSS masks and every
  SVG is checked before it is saved (no scripts, event handlers or outside links).

## Results (real numbers, see [docs/knowledge/benchmarks.md](docs/knowledge/benchmarks.md))
| Clip | Source PNGs | APNG | WebP | dotLottie |
|---|---|---|---|---|
| Transparent bouncing ball, 48×256², balanced | 372 KB | 181 KB | 142 KB | 80 KB |
| Photo-like noisy scene, 36×320×240, balanced | 2685 KB | 88 KB | 83 KB | 28 KB |
| Same scene, lossless | 2685 KB | 188 KB | 126 KB | 90 KB |

Lossless APNG vs baselines: on the ball janimate (274 KB) beats Pillow `optimize=True` (312 KB) and
apngasm `-z1`/`-z2` (290/279 KB). On the noisy scene apngasm wins (162/156 KB vs 188 KB) — details and the
reason in the benchmarks file.

## API
`POST /api/jobs` (multipart `settings` JSON + ordered `frames`) → `{id}` · `GET /api/jobs/{id}` ·
`GET /api/jobs/{id}/files/{name}` · `GET /api/jobs/{id}/zip` · `GET /api/zip?ids=a,b` ·
`DELETE /api/jobs/{id}` · `DELETE /api/jobs/{id}/files/{name}` · `POST /api/jobs/{id}/discard` · `GET /api/info` · `GET /healthz`.
Saved projects: `GET|POST /api/projects` · `GET|POST|DELETE /api/projects/{id}` · `GET /api/projects/{id}/frames/{n}`. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

Env (every one also accepts the old `FRAMECRAFT_` prefix):
| Variable | Default | |
|---|---|---|
| `JANIMATE_ADDR` | `0.0.0.0:8080` | listen address |
| `JANIMATE_MAX_UPLOAD_MB` | `200` | biggest upload per job |
| `JANIMATE_MAX_JOBS` | `2` | jobs encoding at once |
| `JANIMATE_TTL_MIN` | `60` | generated files are deleted this many minutes after they finish |
| `JANIMATE_TOKEN` | unset | a shared password you make up (Bearer header or `?token=`); see [INSTALL.md](INSTALL.md#the-access-token-your-sites-password) |
| `JANIMATE_DATA_DIR` | unset | turns on accounts and server-side saved projects |
| `JANIMATE_ADMIN_USER` / `_ADMIN_PASSWORD` | `admin` / unset | creates the first admin |
| `JANIMATE_SIGNUP` | on | `0` hides "Create an account" |
| `JANIMATE_PROJECT_QUOTA_MB` | `500` | saved-project space per person |
| `JANIMATE_SECURE_COOKIE` | unset | `1` always marks the sign-in cookie `Secure` |

Details: [docs/DEPLOY.md](docs/DEPLOY.md#user-accounts).

Accounts API: `GET /api/me` · `POST /api/login` · `POST /api/logout` · `POST /api/me/password` ·
`POST /api/register` (sign-up, waits for approval; off with `JANIMATE_SIGNUP=0`) ·
admins: `GET|POST /api/users` · `PATCH|DELETE /api/users/{id}` (`{"pending": false}` approves a sign-up, DELETE rejects it).

## Deploy
Docker / compose, systemd + Caddy/nginx, Dokploy (incl. ARM64 Oracle Cloud), GHCR multi-arch images,
Tauri desktop installers, Tauri mobile, PWA: **[docs/DEPLOY.md](docs/DEPLOY.md)**.

## What was tested, and what was not
Tested here (Linux x86_64, Rust 1.97 and 1.100, Chrome headless), and the same suites run in GitHub CI:
- `cargo fmt --check`, `cargo clippy --all-targets -D warnings`, `cargo test`: 21 engine tests, 8 server unit tests and 6 API tests (accounts, private saved projects, expiry)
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
- Playwright e2e (`tests/e2e/ui_test.py`) at 1360 px and 390 px: upload, drag reorder, delete from the ⋮ menu,
  Clear frames brings the drop box back, add a format, Export / Exporting… / Export again and Cancel only while
  running, preview, single and Download all zip downloads, duplicate card, theme, settings persistence, 0 console errors; Chrome's `ImageDecoder` decodes the
  lossless APNG pixel-exact (48/48 frames).
- Extended UI test (`tests/e2e/ui_extended_test.py`): token dialog and 401 retry, keyboard file picker,
  accessible names, replace/delete/drag frames, Add frame tile, quality presets, loop, advanced settings
  (flatten, ping-pong, width, target size), aspect lock, @1x–@4x export scales, per-file and Delete all,
  list/grid frame views, duplicate/collapse/remove card, decode errors, oversize-upload message,
  PWA service worker, offline shell, and an update showing at once instead of the kept copy.
- Accounts and projects test (`tests/e2e/accounts_test.py`): sign-in, Users dashboard, members only see
  their own work, saving and reopening a project, generated files deleted when the page is reloaded, phone layout,
  Branding (colour applied, replacement icon shown, unsafe SVG refused, Reset all, only admins may change it).
- UI sweep (`tests/e2e/ui_sweep_test.py`): phone and desktop, light and dark, signed in as admin; every page
  (sign-in, sign-up, converter, Users, Branding, saved projects, account menu, password dialog) and a card with
  mixed inputs (animated GIF, JPEG, transparent PNG), all four formats, every fit, three sizes, a running export
  cancelled. Fails on page or console errors, failed requests, sideways scrolling, controls off screen,
  unlabeled controls, clipped text or broken images.
- Frames and settings test (`tests/e2e/ui_frames_test.py`): selecting frames by click, Shift, Ctrl, keyboard and tap,
  deleting them together, Undo, replacing the frames from a folder or files with every setting kept, copying settings
  to another card and tab, Images inside Lottie showing only with a Lottie format,
  the picture detail in an exported Lottie, the pills, 390 and 320 px widths.
- File size estimate (**Estimate sizes** button in Compression & file size; it never runs by itself): a rough guide worked
  out in the browser by `web/estimate.js` from strips of 4 frames. Nothing is uploaded. Compared with 90 real files
  (5 animations × 5 settings): 66 within 1.5×, 72 within 2×, median 1.08× of the real size. Very small files of flat art
  (5–12 KB) are guessed 3–5× too big. It took 0.15 s (median) and at most 0.84 s; eight 3375×7308 frames of pure noise
  (46 MB each) took 3 s. Only Chrome was tried; browsers that can't write WebP use a cruder guess for WebP.
- Lasting storage: the server warns (log, and a notice for admins) when its data folder goes away with the container. Tried in
  Docker with no volume, a named volume and a bind mount, replacing the container each time. Not tried in Dokploy itself.
- Move, scale & rotate (preview): engine tests check scale, offset, rotation and cropping for raster and SVG inputs; the UI test drags a corner handle (scales) and the round handle (rotates); the extended UI test
  sets 50% in the preview, exports, and measures the picture in the APNG at half the width. Reset order and the
  swap marks in the list view are covered by the same UI test. Pinch-to-scale was tried with
  simulated touch events in Chrome's phone mode, not on a real phone.
- Preview of big frames: with eight 3375×7308 frames (46 MB of detailed PNG each), showing a frame took about 455 ms
  from the originals and 15 ms from the small preview copies (headless Chrome, no GPU).
- Move, scale & rotate with eight 3375×7308 frames at Source @1x: each drag step took 120 ms (rotate 330 ms) and now takes
  about 17 ms, one screen refresh (headless Chrome, no GPU).
- Long animated inputs: a 20-frame 960×540 GIF showing each frame for 2 s, exported at 30 fps, needed 2380 MB of memory and
  now needs 62 MB, with an identical file.
- Dokploy settings (`deploy/dokploy/`): watch paths checked against every file in the repo with the matcher Dokploy uses
  (micromatch 4.0.8). Swarm settings run in a one-node Docker Swarm: a normal update answered 867 of 867 requests,
  and a version that crashed and one that never became healthy were both rolled back. Not run in Dokploy itself.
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
