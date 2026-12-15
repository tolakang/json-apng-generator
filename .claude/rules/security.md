# Security (uploads, SVG, server)

- **SVG:** parse with `decode::parse_svg` only. `resolve_string` returns `None`, so `<image href>` to local
  files or URLs never loads; only `data:` URIs are decoded. `resources_dir` is `None`. Test:
  `svg_input_works_and_files_are_blocked`.
- **Raster decode limits:** max 8192×8192 input, 512 MiB allocation cap (`image::Limits`); output canvas
  ≤ 4096 px per side; ≤ 3000 frames per job.
- **Uploads:** `DefaultBodyLimit` = `FRAMECRAFT_MAX_UPLOAD_MB`; empty parts ignored; settings JSON is
  parsed then `normalized()` (clamps every numeric field, sanitises the name to `[A-Za-z0-9_-]`).
- **Jobs** run in `spawn_blocking` under `catch_unwind`, limited by a semaphore (`FRAMECRAFT_MAX_JOBS`).
  At most 500 jobs are stored; finished jobs expire after `FRAMECRAFT_TTL_MIN`.
- **Auth:** optional `FRAMECRAFT_TOKEN`; accepted as `Authorization: Bearer` or `?token=` (needed for
  `<img>`/download links). Compared in constant time. `/api/info` and `/healthz` stay public.
  Always use HTTPS in front (Caddy/nginx/Dokploy/Traefik) when a token is set: `?token=` can end up in logs.
- **Accounts** (`FRAMECRAFT_DATA_DIR`): Argon2id hashes only (never log or return them), session token =
  2× UUIDv4 in an HttpOnly SameSite=Strict cookie, `Secure` behind HTTPS. Members see only their own jobs
  (404, not 403). Keep the last-admin and no-self-lockout guards. Test: `accounts_sign_in_roles_and_job_privacy`.
  Sign-ups (`POST /api/register`) are always role user and `pending` until an admin approves; pending users
  cannot sign in or hold a session and never count as admins. At most 50 wait at once. Test:
  `sign_up_waits_for_admin_approval`.
- Responses set `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`;
  download names are filtered to `[A-Za-z0-9._-]`.
- Container runs as a non-root user; no shell-outs anywhere in the server.
- **Saved projects** (`projects.rs`): ids are 32 hex chars, checked before any path is built; frame
  extensions are whitelisted (else `bin`); saves go to a tmp folder then swap in; per-owner quota
  (`FRAMECRAFT_PROJECT_QUOTA_MB`, 507 when full) and 200 projects max. Frames are served with a sandbox CSP.
  Test: `projects_are_private_and_safe`.
- **Browser hardening:** a strict CSP on every response (no inline scripts: the theme script is
  `web/theme.js`), COOP same-origin, Permissions-Policy. `same_origin` refuses cross-site POST/PATCH/DELETE.
  Login/user routes take at most 64 KB; Argon2 hashing is limited to 2 at once; 5 failed logins lock a
  name for 5 min. Generated files are sent `Cache-Control: private, no-store`.
- **Discard:** `POST /api/jobs/{id}/discard` is public; the 128-bit random job id is the permission.
- Never log uploaded file contents or tokens.
