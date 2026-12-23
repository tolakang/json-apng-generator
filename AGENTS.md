# janimate — agent context

janimate turns an ordered image sequence into small **APNG**, **animated WebP**, **Lottie JSON** and
**dotLottie v2 (.lottie)** files for mobile apps and the web. One Rust binary serves a web UI + API and a CLI;
a Tauri 2 shell wraps the same server for desktop/mobile.

## Layout
```
crates/core/      pure engine (no web code): decode → fit → timeline → encoders
  src/settings.rs   Settings (serde), presets, quality→palette/tolerance mapping
  src/decode.rs     image-crate decoders + resvg (SVG at target size, data: hrefs only)
  src/resize.rs     fast_image_resize Lanczos3 (premultiplied), contain/cover/stretch, flatten
  src/quant.rs      NeuQuant + k-means palette (index 0 = transparent), Bayer dither on smooth areas only, PSNR, best_trade
  src/apng.rs       hand-written APNG muxer (delta rects, OVER/SOURCE, dispose ops, colour key, Zopfli)
  src/cancel.rs     Cancel: stops a running export (checked between frames and encoding steps)
  src/webp.rs       WebPAnimEncoder via webp-animation (allow_mixed, minimize_size); stills via webp
  src/lottie.rs     Lottie JSON + dotLottie zip, dedupe, base+patch layers
  src/lib.rs        render(files, settings, progress) -> Report; target-size search; hard size rule
  tests/engine.rs   engine tests (must pass)
crates/server/    axum 0.8 API + rust-embed UI (lib) and `janimate` bin (serve | render | user | health)
  src/lib.rs        routes, auth middleware, job store + reaper, security headers
  src/accounts.rs   users.json, Argon2id, sessions, roles, sign-up approval
  src/projects.rs   saved projects on disk (per owner, quota)
  src/storage.rs    does the data folder outlive the container? (warns admins if not)
  src/branding.rs   brand colour + replacement icons (SVG checked before saving)
  tests/api.rs      API tests (jobs, accounts, sign-up, projects, expiry)
web/              dependency-free ES-module UI + PWA (no build step); vendor/dotlottie-web (MIT)
  app.js            starts the page (theme button, accounts, server info, first card)
  cards.js          the list of cards; deletes generated files when the page is left
  card/card.js      class Card: create, save, remove. Each other file in card/ adds the methods for one job:
                    wire (buttons, inputs, keys), form (settings, sizes), frames (add, select, undo, strip),
                    player, place (move/scale/rotate), zoom, outputs (preview tabs), estimate, results (export)
  settings.js       presets, defaults, size and placement maths (no page elements)
  state.js          shared: `cards`, and `app.info` / `app.store` / `app.copied`
  api.js, util.js   server calls + token; small helpers
  projects-dialog.js, theme-button.js
  accounts.js       sign-in / sign-up, account menu, Users dashboard
  brand.js          Branding page (admin): brand colour + replacement SVG icons
  projects.js       saved projects (server API or IndexedDB)
  estimate.js       worker: rough file sizes in the browser (no server work)
  sw.js             offline copy. A new .js file must be added to its list and to the modulepreload lines in
                    index.html (api_smoke.py checks both); method names must be unique across card/
  theme.js          theme before first paint + one-time FrameCraft→janimate localStorage move
src-tauri/        Tauri 2 desktop/mobile shell (NOT part of the cargo workspace)
scripts/          make_samples.py, bench.py, build_knowledge.py
tests/e2e/        Playwright: ui_test (1360 + 390 px), ui_extended_test, accounts_test, ui_sweep_test, ui_frames_test
tests/smoke/      CLI smoke_test.py, api_smoke.py
deploy/           systemd unit, Caddy + nginx examples, Dokploy notes
docs/             ARCHITECTURE, DEPLOY, ROADMAP, knowledge/, screenshots/
prompts/          reusable prompts (resume, add a format, tune quality)
```

## Commands
```bash
cargo fmt --all && cargo clippy --all-targets -- -D warnings && cargo test   # CI gate
npx eslint@10.1.0 web                                         # CI gate for the web code (eslint.config.mjs)
cargo run --release -p janimate-server -- serve            # http://localhost:8080
cargo run --release -p janimate-server -- render samples/ball --preset balanced --formats apng,webp,dotlottie --out out/
python3 scripts/make_samples.py                               # demo sequences → samples/
python3 scripts/bench.py                                      # → docs/knowledge/benchmarks.md.tables
python3 tests/e2e/ui_test.py                                  # needs `pip install playwright` + Chrome
python3 tests/e2e/ui_extended_test.py && python3 tests/e2e/accounts_test.py && python3 tests/e2e/ui_sweep_test.py && python3 tests/e2e/ui_frames_test.py
python3 tests/smoke/smoke_test.py && python3 tests/smoke/api_smoke.py
python3 scripts/build_knowledge.py                            # regenerate docs/PROJECT-KNOWLEDGE.md
docker build -t janimate . && docker run -p 8080:8080 janimate
```

## Conventions
- Engine stays pure: no tokio/axum/HTTP in `crates/core`. All I/O happens in the server/CLI.
- Every encoder path must keep the **hard rule**: never ship a lossy file larger than the lossless one.
- APNG planning compares against the *reconstructed decoder canvas*, never the previous source frame.
- New settings: add to `Settings` with a serde default, clamp in `normalized()`, expose in UI + CLI, document.
- Permissive licences only (MIT/Apache/BSD/Zlib). `imagequant` (GPL) is banned; use `color_quant`.
- Write measured numbers, not guesses. If you did not run it, say "untested".
- New env settings: read them with `env_var("NAME")` (JANIMATE_ with FRAMECRAFT_ fallback) and document them.
- See `.claude/rules/` for style, quality, security and deployment rules.

## Definition of done
1. `cargo fmt`, `cargo clippy --all-targets -D warnings`, `cargo test` all pass.
2. Behaviour change in the engine → a test in `crates/core/tests/engine.rs`.
3. Size/speed change → re-run `scripts/bench.py`, update `docs/knowledge/benchmarks.md` with real numbers.
4. UI change → all four `tests/e2e/*.py` pass with 0 console errors; refresh screenshots.
   Keep the UI inside `docs/DESIGN.md`. The page's CSP forbids inline scripts and eval.
5. Docs updated (README "tested / untested", ARCHITECTURE, knowledge files) and
   `python3 scripts/build_knowledge.py` re-run.
