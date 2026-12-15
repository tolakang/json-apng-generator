# Prompt: tune FrameCraft size vs quality

Goal: make <FORMAT> smaller on <SAMPLE / my frames in DIR> without dropping below <PSNR dB / visual bar>.
Use the `framecraft-engine` skill (`.claude/skills/framecraft-engine/SKILL.md`).
1. Baseline: `framecraft render DIR --quality Q --effort E --formats F --json` and the bench script.
2. Find where bytes go (per-frame chunk dump for APNG; asset sizes inside the .lottie zip).
3. Try one lever at a time (delta/dispose/blend, palette size and dither, filters, deflate effort, WebP
   options, Lottie layout and codec). Measure size, time and PSNR for each; keep a table.
4. Keep every test green; lossless must stay pixel-exact (also check the Chrome decode in the e2e test).
5. Record the winning change and the numbers in `docs/knowledge/benchmarks.md` and
   `docs/knowledge/apng-optimization.md`.
