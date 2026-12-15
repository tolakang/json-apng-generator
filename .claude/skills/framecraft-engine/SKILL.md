---
name: framecraft-engine
description: Tune, debug or extend the FrameCraft encoding pipeline (APNG, WebP, Lottie, dotLottie) for size, speed or correctness.
---

# FrameCraft engine: tuning and debugging

Use this when a file is too big, too slow, looks wrong, or fails to decode somewhere.

## 1. Reproduce with real numbers
```bash
python3 scripts/make_samples.py                     # if samples/ is missing
cargo build --release -p framecraft-server
target/release/framecraft render <dir> --quality Q --effort E --formats apng,webp,dotlottie --out /tmp/o --json
```
The JSON report has per-output `size`, `quality` (after target search), `encode_ms`, `note` and `warnings`.

## 2. Know where bytes go (APNG)
Dump frame rects, dispose/blend ops and compressed size per frame:
```python
import struct
d=open('/tmp/o/x.png','rb').read(); i=8
while i<len(d):
    l,=struct.unpack('>I',d[i:i+4]); t=d[i+4:i+8]; c=d[i+8:i+8+l]
    if t==b'fcTL': print(struct.unpack('>IIIIIHHBB',c))   # seq,w,h,x,y,num,den,dispose,blend
    if t in (b'IDAT',b'fdAT'): print('  data',l)
    i+=12+l
```
Compare with `apngasm out.png frames/*.png 1 24 -z1` on the same frames.

## 3. Levers, in order of impact
1. **Delta + blend/dispose** (`apng::plan_frames`): changed rect vs reconstructed canvas; OVER makes
   unchanged pixels transparent (needs alpha, palette index 0, or the RGB tRNS colour key);
   dispose NONE/BACKGROUND/PREVIOUS chosen by `cost = changed*8 + area/8`.
2. **Palette vs true-colour** (`lib::encode_apng`): exact palette when ≤256 colours; else NeuQuant at
   `quality_to_colors(q)` vs true-colour with `quality_to_tolerance(q)`; smaller wins.
3. **Dither**: ordered spread `96/cbrt(n)`; `none` is ~15–20 % smaller on soft gradients but bands.
4. **Filters**: effort 1 = one strategy, 2 = none+adaptive, 3 = +4 uniform filters.
5. **Deflate**: zlib 6/9; effort 3 adds Zopfli (iterations from `zopfli_iterations`, hard 8 s deadline
   `ZOPFLI_BUDGET`). Zopfli result kept only if ≤ zlib-9.
6. **WebP**: `allow_mixed` + `minimize_size` (effort 3); lossy alpha_quality = q+15.
7. **Lottie**: patch layout only for opaque content; Auto codec picks smallest of PNG/WebP(/JPEG).

## 4. Correctness checks (run after any change)
```bash
cargo test -p framecraft-core            # pixel-exact lossless, PSNR, alpha, merge, target size, SVG
python3 tests/e2e/ui_test.py             # browser decode of lossless APNG must report maxDiff 0
```
Known decoder quirk: image-rs 0.25 mishandles PREVIOUS after BACKGROUND; the encoder never emits that pair.

## 5. Record
Update `docs/knowledge/benchmarks.md` (re-run `scripts/bench.py`) and note trade-offs in
`docs/knowledge/apng-optimization.md`.
