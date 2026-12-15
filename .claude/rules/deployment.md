# Deployment rules

- One artefact: the `framecraft` binary with the UI embedded (`rust-embed`). Docker image = that binary on
  `debian:bookworm-slim`, user `framecraft`, port 8080, `HEALTHCHECK` on `/healthz`.
- Config only via env: `FRAMECRAFT_ADDR`, `FRAMECRAFT_MAX_UPLOAD_MB`, `FRAMECRAFT_MAX_JOBS`,
  `FRAMECRAFT_TTL_MIN`, `FRAMECRAFT_TOKEN`, `FRAMECRAFT_DATA_DIR`, `FRAMECRAFT_ADMIN_USER`,
  `FRAMECRAFT_ADMIN_PASSWORD`, `FRAMECRAFT_SECURE_COOKIE`, `FRAMECRAFT_PROJECT_QUOTA_MB`, `FRAMECRAFT_SIGNUP`. Document any new variable in README + docs/DEPLOY.md.
- Results live in memory: plan RAM ≈ max_jobs × (upload size × ~6 decoded) + stored outputs. Restarting
  loses jobs (by design).
- Multi-arch images (amd64 + arm64) are built by `.github/workflows/docker.yml` and pushed to GHCR.
  Oracle Cloud Ampere (ARM64) uses the arm64 image.
- Desktop/mobile releases: `.github/workflows/release-desktop.yml` and `mobile.yml`; signing secrets are
  documented in docs/DEPLOY.md and must never be committed.
- Put a TLS reverse proxy in front for anything public; set `FRAMECRAFT_TOKEN` on public hosts.
