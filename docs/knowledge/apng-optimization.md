# APNG optimisation

Sources: [APNG specification (Mozilla wiki)](https://wiki.mozilla.org/APNG_Specification),
[PNG 3rd edition (W3C, includes APNG chunks)](https://www.w3.org/TR/png-3/),
[apngasm / apngopt](https://sourceforge.net/projects/apngasm/), [oxipng](https://github.com/shssoichiro/oxipng),
[Zopfli](https://github.com/google/zopfli). Behaviour below was verified by janimate's tests and by decoding
output in Chrome (`ImageDecoder`) and image-rs.

## Chunk layout
`PNG sig · IHDR · acTL(num_frames, num_plays) · [PLTE · tRNS] · fcTL#0 · IDAT… · (fcTL · fdAT…)* · IEND`
- `acTL.num_plays = 0` loops forever. `num_frames` must equal the number of fcTL chunks.
- Sequence numbers are shared by fcTL and fdAT and start at 0. fdAT = 4-byte sequence + zlib data.
- fcTL before IDAT makes the default image frame 0 of the animation (janimate always does this, so
  non-APNG viewers show frame 0). Frame 0 must cover the full canvas at (0,0).
- `fcTL`: width, height, x/y offset, delay_num/delay_den (den 0 = 1/100 s), dispose_op, blend_op.

## Dispose and blend ops
| dispose | after showing the frame |  | blend | how the frame is drawn |
|---|---|---|---|---|
| NONE (0) | leave canvas as is | | SOURCE (0) | replace the rect, alpha included |
| BACKGROUND (1) | clear the rect to transparent black | | OVER (1) | alpha-composite onto the canvas |
| PREVIOUS (2) | restore the rect to before the frame | | | |

- PREVIOUS on the first frame is treated as BACKGROUND.
- OVER lets unchanged pixels inside the rect be fully transparent, which compresses to nearly nothing.
  It is only exact when every changed pixel is opaque, or the canvas pixel under it is fully transparent.
- janimate tracks the exact decoder canvas and, per frame, picks the previous frame's dispose op that makes
  the new frame cheapest (`changed_pixels*8 + rect_area/8`), like apngopt's greedy search.
- **image-rs 0.25 quirk:** it restores the wrong canvas for PREVIOUS right after a BACKGROUND frame; the
  encoder never emits that pair. Chrome decodes all combinations correctly.

## Changed-rectangle cropping and the drift trap
Compare each new frame against the **reconstructed canvas** (what the decoder will show), not the previous
source frame. With a tolerance (lossy mode), "unchanged" pixels keep the canvas value; if you compared with
the previous *source* frame, sub-tolerance changes would accumulate into visible drift. Pixels where both
sides are fully transparent always count as unchanged.

## Opaque true-colour + OVER: the tRNS colour key
An RGB (colour type 2) image can carry a tRNS chunk naming one colour as fully transparent. janimate finds
a colour no frame uses (2^24-bit set), writes it as the key and uses it for "unchanged" pixels in OVER frames.
On the noisy photo scene this cut lossless APNG from 1811 KB to ~188 KB (apngasm uses the same trick).

## Global palette and bit depth
- ≤ 256 distinct colours across all frames → exact palette: lossless and almost always smallest.
- Otherwise lossy: NeuQuant (`color_quant`, MIT) trained on a subsample of all frames, with index 0 reserved
  for transparent. tRNS is written up to the last non-opaque entry.
- The palette is then refined with a few k-means rounds (more at higher effort), measuring colour distance weighted
  by alpha. Ordered dither goes only on smooth gradients, where it hides banding. On edges and detail it was
  grain: it softened lines and made the file bigger, because noise does not compress.
- Measured on five clips before and after (quality 55 / 80 / 92, median): size −14 / −15 / −14 %, PSNR +3.5 / +4.3 /
  +4.3 dB, SSIM 0.911 → 0.969, 0.939 → 0.984, 0.947 → 0.987. Not every clip shrinks: see benchmarks.md.
- Pack indices at 1/2/4/8 bits from palette size. Low bit depths compress better with filter None.

## Filters and deflate
- Per-row adaptive filtering (minimum sum of absolute differences) for true-colour; filter None usually wins
  for palette images. Effort 2 tries both, effort 3 also tries the four uniform filters; the smallest
  zlib-9 result wins.
- Effort 3 recompresses the winner with Zopfli. Zopfli speed varies 5–10× with content (long transparent
  runs are slow), so janimate uses both an iteration estimate scaled by total raw bytes and a hard 8 s
  wall-clock deadline (`ZOPFLI_BUDGET`); after it, remaining frames keep zlib-9. Zopfli output is kept only
  when it is not larger than zlib-9.

## Dirty transparency
Fully transparent pixels are normalised to `(0,0,0,0)` before encoding, so they diff and compress as one value.

## Merging identical frames
Consecutive identical frames (or frames identical to the canvas) become one frame with a longer delay.

## Delays without drift
- Integer fps: `delay = ticks / fps` exactly (e.g. 3 merged frames at 24 fps → 3/24).
- Fractional fps (29.97): delay_i = round(end_i·1000/fps) − round(start_i·1000/fps) in ms, so the sum
  always equals the true duration. Test: `fractional_fps_does_not_drift`.
- Browsers clamp very short frame delays (the long-standing GIF convention is ≤ 10 ms → 100 ms; APNG
  handling varies by browser and was not measured here), so janimate warns above 100 fps.

## Lossy vs lossless guard
For q < 100 janimate encodes palette, true-colour-with-tolerance and lossless at the same probe effort,
ships the smaller lossy one, and falls back to lossless if that is smaller (the hard rule). Soft alpha
shadows and smooth gradients are where palette APNG can lose to true-colour delta APNG.
