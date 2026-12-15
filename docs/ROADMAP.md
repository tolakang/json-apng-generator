# Roadmap

## Next
- Close the lossless gap to apngasm on noisy opaque clips: libdeflate/zlib-rs backend, per-frame Zopfli
  budget that favours the biggest wins, try `-z2`-style 7-Zip deflate.
- Animated GIF/WebP *inputs* expanded to frames (today only the first frame is read).
- Grayscale / grayscale+alpha APNG colour types when content allows.
- Persist jobs to disk optionally (`FRAMECRAFT_DATA_DIR`) so restarts keep results.
- Server-sent events instead of polling for progress.
- Cancel a running job (cooperative cancellation flag checked between frames).

## Later
- Per-card queue priority; resumable uploads for very large sequences.
- Lottie: shared palette PNG assets, sprite-sheet assets with masks, dotLottie themes.
- AVIF sequence output (licence check of encoders first).
- Real-device testing of Tauri Android/iOS builds and store-ready signing.
- Accessibility audit with a screen reader (VoiceOver, TalkBack).

## Done (0.1.0)
Engine, API, CLI, web UI/PWA, Docker, CI, release workflows (untested on CI here), benchmarks, e2e test.
