# FrameCraft

Turn an image sequence into small **APNG**, **animated WebP**, **Lottie JSON** and **dotLottie (.lottie)**
files for mobile apps and the web. One Rust binary gives you a web app (installable PWA), an HTTP API and a
CLI; a Tauri 2 shell packages the same thing as a desktop (and, untested, mobile) app.

![Desktop UI](docs/screenshots/desktop-1360-2-generated-dotlottie.png)

**Installing?** Step-by-step guides for Mac, Windows, Linux, a VPS and Dokploy: **[INSTALL.md](INSTALL.md)**.

## Quick start
```bash
# needs Rust 1.88+ and a C compiler (libwebp is compiled from source)
cargo run --release -p framecraft-server -- serve          # open http://localhost:8080

# CLI: folder (natural filename order) → outputs
cargo run --release -p framecraft-server -- render ./frames \
  --preset balanced --fps 24 --formats apng,webp,dotlottie,lottie --out ./out
#   other flags: --quality 1-100 --effort 1-3 --width --height --target-kb --dither none|ordered
#                --background '#fff' --loops --name --settings settings.json --json

docker compose up -d                                       # or the Docker image
```

## What it does
- **Inputs:** PNG, JPG, GIF (first frame), WebP, BMP, TIFF, ICO, TGA, QOI, PNM and SVG. SVG is rendered
  directly at the output size by resvg; only `data:` hrefs are allowed (no files, no network).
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

Lossless APNG vs baselines: on the ball FrameCraft (274 KB) beats Pillow `optimize=True` (312 KB) and
apngasm `-z1`/`-z2` (290/279 KB). On the noisy scene apngasm wins (162/156 KB vs 188 KB) — details and the
reason in the benchmarks file.

## API
`POST /api/jobs` (multipart `settings` JSON + ordered `frames`) → `{id}` · `GET /api/jobs/{id}` ·
`GET /api/jobs/{id}/files/{name}` · `GET /api/jobs/{id}/zip` · `GET /api/zip?ids=a,b` ·
`DELETE /api/jobs/{id}` · `GET /api/info` · `GET /healthz`. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

Env: `FRAMECRAFT_ADDR` (0.0.0.0:8080), `FRAMECRAFT_MAX_UPLOAD_MB` (200), `FRAMECRAFT_MAX_JOBS` (2),
`FRAMECRAFT_TTL_MIN` (60), `FRAMECRAFT_TOKEN` (unset = open; set = Bearer header or `?token=`).

## Deploy
Docker / compose, systemd + Caddy/nginx, Dokploy (incl. ARM64 Oracle Cloud), GHCR multi-arch images,
Tauri desktop installers, Tauri mobile, PWA: **[docs/DEPLOY.md](docs/DEPLOY.md)**.

## What was tested, and what was not
Tested here (Linux x86_64, 4 threads, Rust 1.97, Chrome 158 headless):
- `cargo fmt --check`, `cargo clippy --all-targets -D warnings`, `cargo test`: 13 engine tests + 2 API tests
  pass (pixel-exact lossless APNG, lossy PSNR > 30 dB, alpha kept, Zopfli ≤ fast path, Lottie/dotLottie
  structure, duplicate merging, target size, SVG works and blocks file/URL hrefs, garbage rejected,
  fractional-fps timing, reverse/ping-pong, WebP decodes, full API flow with token auth and zips).
- Playwright e2e (`tests/e2e/ui_test.py`) at 1360 px and 390 px: upload, reorder, generate 4 formats,
  preview APNG/WebP/dotLottie, download (single + all-cards zip), theme toggle, settings persistence,
  **0 console errors**. Chrome's own `ImageDecoder` decodes the lossless APNG pixel-exact (48/48 frames).
- Benchmarks and baseline comparison (`scripts/bench.py`) — numbers above are from real runs.
- Tauri desktop shell: `cargo build` on Linux and launched under Xvfb; the embedded server answered on a
  random 127.0.0.1 port and the WebKitGTK window rendered the UI
  ([screenshot](docs/screenshots/tauri-linux-webkitgtk.png)).

Not tested:
- **Docker image build/run** — the sandbox had no package-mirror network inside `docker build`; the
  Dockerfile is standard but unverified. Same for docker-compose and the GHCR multi-arch workflow.
- **GitHub Actions workflows** (CI, Docker, desktop release, mobile) — syntax-checked only, never run.
- **Tauri installers** (`cargo tauri build`: .dmg/.msi/.exe/.deb/.AppImage), macOS and Windows builds,
  code signing, and **all Android/iOS builds** — not built or run.
- systemd unit, Caddy/nginx configs and the Dokploy guide — not deployed.
- Real phones, Safari/Firefox, screen readers, and PWA install on a device.
- Animated GIF/WebP inputs use only the first frame.

## Licence
MIT OR Apache-2.0. Dependencies are permissive (no `imagequant`). The vendored
`web/vendor/dotlottie-web` (0.83.2) is MIT.

## Working on it
Start with [AGENTS.md](AGENTS.md). Everything an assistant needs is in the repo (`.claude/`, `docs/`,
`prompts/`); `docs/PROJECT-KNOWLEDGE.md` is the single merged file for a Claude Project's knowledge.
