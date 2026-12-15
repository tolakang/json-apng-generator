# Image-quality guardrails

- **Hard rule:** never ship a lossy output that is larger than the lossless one. `encode_apng` and
  `encode_webp` enforce it; keep it when you touch them. Test: `lossy_never_larger_than_lossless`.
- Quality 100 = lossless and must be **pixel-exact** (fully transparent pixels may change colour only).
  Tests: `lossless_apng_is_pixel_exact`; the e2e test also decodes with Chrome's `ImageDecoder`.
- Lossy PSNR floor: ≥ 30 dB on the bouncing-ball fixture at q70 (`lossy_psnr_above_threshold...`).
- Alpha must survive: soft shadows keep partial alpha; transparent stays transparent.
- Unchanged-pixel tests compare against the reconstructed decoder canvas so error cannot accumulate.
- Use ordered (Bayer) dither for animation; error diffusion makes every frame differ and kills deltas.
- Palette vs true-colour: compare both at the same effort and ship the smaller one, with a note.
- Target-size search lowers quality only; if quality 1 still misses, ship the smallest and warn.
- Frame timing: integer fps → exact `ticks/fps` delays; fractional fps → cumulative-rounded ms (no drift).
  Warn when fps > 100 (browsers clamp very short delays).
- Any change that moves sizes: re-run `scripts/bench.py` and record the numbers.
