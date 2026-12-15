# Prompt: add an output format to FrameCraft

Add the output format <FORMAT, e.g. "AVIF sequence"> to FrameCraft.
1. Research the current spec and the best permissive-licence (MIT/Apache) Rust encoder; cite sources in
   `docs/knowledge/<format>.md`. No GPL crates.
2. Engine: add a `Format` variant (ext + mime) in `crates/core/src/settings.rs`, a module
   `crates/core/src/<format>.rs`, and wire it into `render()` in `lib.rs` through `with_target()` so target
   size works. Keep the hard rule (lossy never larger than lossless).
3. Tests in `crates/core/tests/engine.rs`: decodes with a reference decoder, frame count and timing correct,
   alpha preserved, lossless exact if the format has a lossless mode.
4. Server: nothing to change unless the MIME needs special handling; check `/api/info.formats`.
5. UI: add a checkbox in `web/index.html` (`input[name=fmt]`) and a preview branch in `Card.showTab`.
   CLI: the `--formats` list works automatically via serde.
6. Re-run `scripts/bench.py` and `tests/e2e/ui_test.py`; update README, ARCHITECTURE and benchmarks.
