# Roadmap

## Next
- Close the lossless gap to apngasm on noisy opaque clips: libdeflate/zlib-rs backend, per-frame Zopfli
  budget that favours the biggest wins, try `-z2`-style 7-Zip deflate.
- Grayscale / grayscale+alpha APNG colour types when content allows.
- Keep sign-in sessions across restarts (today a restart signs everyone out).
- Email an admin when someone signs up; password reset by email.
- Server-sent events instead of polling for progress.
- Cancel a running job (cooperative cancellation flag checked between frames).

## Later
- Per-card queue priority; resumable uploads for very large sequences.
- Lottie: shared palette PNG assets, sprite-sheet assets with masks, dotLottie themes.
- AVIF sequence output (licence check of encoders first).
- Real-device testing of Tauri Android/iOS builds and store-ready signing.
- Accessibility audit with a screen reader (VoiceOver, TalkBack).

## Done (0.1.0)
Engine, API, CLI, web UI/PWA, Docker, CI, desktop and mobile release workflows (all passing on GitHub Actions), benchmarks, smoke tests, e2e tests.
Also: user accounts with admin-approved sign-up, saved projects, generated files deleted after 1 hour or on
leave, security hardening (CSP, same-origin writes, login limits), rename from FrameCraft to janimate.
