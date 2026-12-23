# Animated WebP

Sources: [WebP container / WebPAnimEncoder API](https://developers.google.com/speed/webp/docs/container-api),
[libwebp `mux.h` (WebPAnimEncoderOptions)](https://chromium.googlesource.com/webm/libwebp/+/HEAD/src/webp/mux.h),
[webp-animation crate](https://crates.io/crates/webp-animation).

- janimate uses libwebp's **WebPAnimEncoder** through `webp-animation`, which exposes `allow_mixed`,
  `minimize_size`, `kmin`/`kmax`. The `webp` crate's animation encoder cannot set `allow_mixed`.
- `allow_mixed = true` (lossy mode): the encoder picks lossy or lossless per frame. On transparent sprites
  this can roughly halve size versus pure lossy.
- `minimize_size = true` at effort 3: slower, tries more sub-frame/blend combinations.
- `kmin = kmax = 0`: key-frame insertion disabled (smallest files; seeking is not needed for UI animations).
- `method` = 2 / 4 / 6 for effort 1 / 2 / 3. Lossy `alpha_quality = min(100, q + 15)` keeps soft alpha clean;
  `use_sharp_yuv` is always on (sharper coloured edges).
- For lossless WebP the libwebp "quality" is search time: 100 at effort 3, 75 below. At 100 a busy 60-frame 300×300
  clip took over 28 s; at 75 it takes about 11 s.
- For q < 100 a palette version stored losslessly also competes with the lossy one.
- Timestamps are cumulative-rounded ms, like APNG fractional delays.
- Hard rule: for q < 100 a lossless encode (method ≤ 4) is also made; if it is not larger, it ships.
- Still WebP (for Lottie assets) uses the `webp` crate with `WebPConfig` (lossless or lossy, method from effort).
