# Lottie and dotLottie

Sources: [Lottie animation format spec](https://lottie.github.io/lottie-spec),
[dotLottie v2.0 specification](https://dotlottie.io/spec/2.0) (fetched 2026-12-15),
[dotLottie format structure (LottieFiles docs)](https://docs.lottiefiles.com/en/format/dotlottie/structure),
[dotlottie-web player](https://github.com/LottieFiles/dotlottie-web).

## Image-sequence Lottie
A raster sequence becomes image layers (`ty: 2`) that reference image assets:
```json
{"v":"5.7.4","fr":24,"ip":0,"op":48,"w":256,"h":256,
 "assets":[{"id":"img_0","w":256,"h":256,"u":"","p":"data:image/png;base64,…","e":1}],
 "layers":[{"ty":2,"refId":"img_0","ind":1,"ip":0,"op":1,"st":0,
            "ks":{"o":{"a":0,"k":100},"r":{"a":0,"k":0},"p":{"a":0,"k":[0,0,0]},
                  "a":{"a":0,"k":[0,0,0]},"s":{"a":0,"k":[100,100,100]}}}]}
```
- `ip`/`op` are in frames at `fr`. A layer is visible on `[ip, op)`. Merged duplicates = one layer with a
  longer range. Identical images anywhere in the sequence share one asset (hash + byte compare).
- The first layer in `layers` is drawn on top.
- `e: 1` + data URI = embedded (Lottie JSON output). Base64 adds ~33 %.

## dotLottie v2 (.lottie)
ZIP (Deflate) with:
```
manifest.json       {"version":"2","generator":"janimate 0.1.0","animations":[{"id":"<name>"}]}
a/<name>.json       the animation; assets use "u":"/i/","p":"img_0.png","e":0
i/img_0.png …       image assets (stored, they are already compressed)
```
- Animation ids must match `^[a-zA-Z0-9._ -]+$`; janimate names are sanitised to `[A-Za-z0-9_-]`.
- Required manifest fields: `version` ("2") and `animations[].id`. Unknown manifest properties are not allowed.
- MIME `application/zip+dotlottie`, extension `.lottie`.

## Asset codec
`lottie_image`: Auto / PNG / JPEG / WebP.
- Lossless (q100): Auto picks the smaller of optimised PNG and lossless WebP per asset.
- Lossy: Auto compares palette PNG, palette in lossless WebP, lossy WebP, (opaque only) JPEG and, for flat art, full
  lossless WebP. It takes the sharpest one that costs at most 1.5× the smallest. With `target_kb` only size counts.
- WebP assets play in dotlottie-web and lottie-web (browser `<img>` decode), on Android and on iOS 14+.
  Very old players may lack WebP; choose `png` for maximum compatibility (janimate warns).

## Picture detail
`lottie_detail`: how many pixels a picture stores per canvas pixel, each way. A 120×120 Lottie with 120×120 pictures
looks soft on a 3x phone and in any larger box, so the pictures hold more pixels and the layer scales them down.
- 0 (Auto): 3×, or 4× when lossless, as long as the picture's longest side stays within 1024 px. Larger exports get 1×.
- 1, 2, 3 …: that factor. The web UI's **Full** sends 64, meaning everything the source has.
- Never more than the source has, never over 4096 px. With `target_kb`, detail is halved until the size fits.

## Base + patch layers (opaque sequences)
Raw frames have no inter-frame delta, so for opaque content with `delta` on janimate also builds:
1. a background layer spanning the whole animation = per-pixel duration-weighted **mode** of all frames;
2. per frame, a patch layer cropped to the bounding box of pixels that differ from the background (by more
   than the quality tolerance); inside the crop, pixels equal to the background become transparent.

Both layouts are encoded at effort 1 and the smaller wins (the "size check"). Skipped for content with alpha:
a patch cannot erase pixels of the layer below. On the photo-like scene this took lossless dotLottie from
1.3 MB to ~90 KB.

## Players and performance
Image-sequence Lottie decodes a bitmap per asset; keep assets few and small for mobile. janimate warns when
frames × pixels exceed 60 M.
