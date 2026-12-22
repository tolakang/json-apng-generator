# Deployment rules

- One artefact: the `janimate` binary with the UI embedded (`rust-embed`). Docker image = that binary on
  `debian:bookworm-slim`, user `janimate`, port 8080, `HEALTHCHECK` on `/healthz`.
- Config only via env: `JANIMATE_ADDR`, `JANIMATE_MAX_UPLOAD_MB`, `JANIMATE_MAX_JOBS`,
  `JANIMATE_TTL_MIN`, `JANIMATE_TOKEN`, `JANIMATE_DATA_DIR`, `JANIMATE_ADMIN_USER`,
  `JANIMATE_ADMIN_PASSWORD`, `JANIMATE_SECURE_COOKIE`, `JANIMATE_PROJECT_QUOTA_MB`, `JANIMATE_SIGNUP`. Document any new variable in README + docs/DEPLOY.md.
- Results live in memory: plan RAM ≈ max_jobs × (upload size × ~6 decoded) + stored outputs. Restarting
  loses jobs (by design).
- Multi-arch images (amd64 + arm64) are built by `.github/workflows/docker.yml` and pushed to GHCR.
  Oracle Cloud Ampere (ARM64) uses the arm64 image.
- Dokploy: `deploy/dokploy/` holds the watch paths and swarm settings. If the `Dockerfile` copies a new path, add it to
  `watch-paths.txt` and INSTALL.md 5.4 too. The image stops on SIGINT so open downloads finish.
- Desktop/mobile releases: `.github/workflows/release-desktop.yml` and `mobile.yml`; signing secrets are
  documented in docs/DEPLOY.md and must never be committed.
- Put a TLS reverse proxy in front for anything public; set `JANIMATE_TOKEN` on public hosts.
