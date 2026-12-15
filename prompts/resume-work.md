# Prompt: resume work on FrameCraft

You are continuing work on FrameCraft (Rust engine + axum server + no-build web UI + Tauri shell).
1. Read `AGENTS.md`, then `.claude/rules/*.md`, then `docs/ROADMAP.md` and `docs/knowledge/benchmarks.md`.
2. Run `cargo fmt --all -- --check && cargo clippy --all-targets -- -D warnings && cargo test` and report the
   result before changing anything.
3. Pick the task: <DESCRIBE THE TASK, or "the first item under Next in docs/ROADMAP.md">.
4. Keep a task list. Verify by running things; never claim something works without running it.
5. Finish with the Definition of Done in AGENTS.md, and list explicitly what you did not test.
