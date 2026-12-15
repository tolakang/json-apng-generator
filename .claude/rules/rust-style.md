# Rust style

- Edition 2021, MSRV 1.88. `rustfmt.toml` sets `max_width = 120`. Run `cargo fmt --all`.
- `cargo clippy --all-targets -- -D warnings` must be clean. Do not add blanket `#[allow]`s; a targeted
  allow needs a one-line reason.
- Errors: `framecraft_core::Error` (thiserror) in the engine, `anyhow` only in binaries. No `unwrap()` on
  user input; `expect("reason")` only for invariants (in-memory writes, validated buffers).
- Engine functions are synchronous and CPU-bound; parallelise with `rayon` (`par_iter`, `join`). The server
  calls the engine inside `spawn_blocking` + `catch_unwind`.
- Keep allocations predictable: frames are `image::RgbaImage`; avoid cloning frame vectors in hot loops.
- Public items get a doc comment that states *why*, not just *what*.
- Tests: deterministic synthetic frames generated in-test; no network, no fixtures larger than a few KB.
