# Mobile and web targets

| Format | Web | Android | iOS | Notes |
|---|---|---|---|---|
| APNG | All current browsers (`<img>`) | ImageDecoder/`AnimatedImageDrawable` (API 28+) or a library (e.g. Glide with APNG plugin) | `UIImage` animated via ImageIO (iOS 8+) | Shows frame 0 where unsupported |
| Animated WebP | All current browsers | `AnimatedImageDrawable` (API 28+), Glide/Fresco | iOS 14+ / Safari 14+ via ImageIO | Usually smallest for photos |
| Lottie JSON | lottie-web, dotlottie-web | lottie-android | lottie-ios | Embedded base64 images, +33 % |
| dotLottie | dotlottie-web, dotlottie-react etc. | dotlottie-android | dotlottie-ios | Zip, images stored separately |

Practical guidance:
- Small UI animations with transparency: try all formats and keep the smallest that your player supports;
  FrameCraft reports every size side by side.
- Photo-like opaque loops: WebP lossy or dotLottie with patch layers are usually smallest.
- Flat art with few colours: APNG with an exact palette is lossless and tiny.
- Keep dimensions at the display size (×2 for retina at most). Bitmaps cost memory, not just download size.
- Browsers clamp very short frame delays; keep fps ≤ 60 for UI animations.

The support matrix above is from general platform knowledge, not measured in this project (only Chrome
158 headless was tested, see README).
