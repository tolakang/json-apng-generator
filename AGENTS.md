# FrameCraft — agent context

FrameCraft turns an ordered image sequence into small **APNG**, **animated WebP**, **Lottie JSON** and
**dotLottie v2 (.lottie)** files for mobile apps and the web. One Rust binary serves a web UI + API and a CLI;
a Tauri 2 shell wraps the same server for desktop/mobile.

## Layout
```
crates/core/      pure engine (no web code): decode → fit → timeline → encoders
  src/settings.rs   Settings (serde), presets, quality→palette/tolerance mapping
  src/decode.rs     image-crate decoders + resvg (SVG at target size, data: hrefs only)
  src/resize.rs     fast_image_resize Lanczos3 (premultiplied), contain/cover/stretch, flatten
  src/quant.rs      NeuQuant global palette (index 0 = transparent), Bayer 8×8 ordered dither, PSNR
  src/apng.rs       hand-written APNG muxer (delta rects, OVER/SOURCE, dispose ops, colour key, Zopfli)
  src/webp.rs       WebPAnimEncoder via webp-animation (allow_mixed, minimize_size); stills via webp
  src/lottie.rs     Lottie JSON + dotLottie zip, dedupe, base+patch layers
  src/lib.rs        render(files, settings, progress) -> Report; target-size search; hard size rule
  tests/engine.rs   engine tests (must pass)
crates/server/    axum 0.8 API + rust-embed UI (lib) and `framecraft` bin (serve | render)
web/              dependency-free ES-module UI + PWA (no build step); vendor/dotlottie-web (MIT)
src-tauri/        Tauri 2 desktop/mobile shell (NOT part of the cargo workspace)
scripts/          make_samples.py, bench.py, build_knowledge.py
tests/e2e/        Playwright UI test (desktop 1360 px + mobile 390 px)
deploy/           systemd unit, Caddy + nginx examples, Dokploy notes
docs/             ARCHITECTURE, DEPLOY, ROADMAP, knowledge/, screenshots/
prompts/          reusable prompts (resume, add a format, tune quality)
```

## Commands
```bash
cargo fmt --all && cargo clippy --all-targets -- -D warnings && cargo test   # CI gate
cargo run --release -p framecraft-server -- serve            # http://localhost:8080
cargo run --release -p framecraft-server -- render samples/ball --preset balanced --formats apng,webp,dotlottie --out out/
python3 scripts/make_samples.py                               # demo sequences → samples/
python3 scripts/bench.py                                      # → docs/knowledge/benchmarks.md.tables
python3 tests/e2e/ui_test.py                                  # needs `pip install playwright` + Chrome
python3 scripts/build_knowledge.py                            # regenerate docs/PROJECT-KNOWLEDGE.md
docker build -t framecraft . && docker run -p 8080:8080 framecraft
```

## Conventions
- Engine stays pure: no tokio/axum/HTTP in `crates/core`. All I/O happens in the server/CLI.
- Every encoder path must keep the **hard rule**: never ship a lossy file larger than the lossless one.
- APNG planning compares against the *reconstructed decoder canvas*, never the previous source frame.
- New settings: add to `Settings` with a serde default, clamp in `normalized()`, expose in UI + CLI, document.
- Permissive licences only (MIT/Apache/BSD/Zlib). `imagequant` (GPL) is banned; use `color_quant`.
- Write measured numbers, not guesses. If you did not run it, say "untested".
- See `.claude/rules/` for style, quality, security and deployment rules.

## Definition of done
1. `cargo fmt`, `cargo clippy --all-targets -D warnings`, `cargo test` all pass.
2. Behaviour change in the engine → a test in `crates/core/tests/engine.rs`.
3. Size/speed change → re-run `scripts/bench.py`, update `docs/knowledge/benchmarks.md` with real numbers.
4. UI change → `tests/e2e/ui_test.py` passes with 0 console errors; refresh screenshots.
5. Docs updated (README "tested / untested", ARCHITECTURE, knowledge files) and
   `python3 scripts/build_knowledge.py` re-run.
