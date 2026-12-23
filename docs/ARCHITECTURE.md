# Architecture

```
            ┌──────────── web/ (ES modules, PWA) ────────────┐
 browser ──▶│ cards · drop/folder · strip · player · results │
            └───────────────┬────────────────────────────────┘
                            │ multipart POST /api/jobs, poll GET /api/jobs/{id}
 ┌──────────────────────────▼──────────────────────────────────┐
 │ crates/server (axum 0.8)                                    │
 │  security headers (CSP) · same-origin check for writes      │
 │  auth: open | token | accounts (cookie session, owner check)│
 │  semaphore(max_jobs) → spawn_blocking + catch_unwind        │
 │  → in-memory job store (deleted ttl after finish, 500 max)  │
 │  data dir: users.json · projects/<owner>/<id>/ (saved work) │
 │  rust-embed static UI · zip bundles · CLI `janimate render`│
 └──────────────────────────┬──────────────────────────────────┘
                            │ render(files, settings, progress) -> Report
 ┌──────────────────────────▼──────────────────────────────────┐
 │ crates/core                                                 │
 │ prepare: probe → decode (rayon) → SVG@size | Lanczos fit →  │
 │          flatten → clean alpha → reverse/ping-pong → merge  │
 │ APNG:    exact palette | NeuQuant+k-means vs true-colour    │
 │          → plan (rects, dispose, OVER/SOURCE) → filters →   │
 │          zlib/Zopfli (rayon, budget) → mux                  │
 │ WebP:    WebPAnimEncoder (allow_mixed, minimize_size)       │
 │ Lottie:  full vs base+patch layout → assets (PNG/WebP/JPEG) │
 │          → JSON (data URIs) + dotLottie v2 zip              │
 │ target_kb: binary search on quality at effort ≤2, re-encode │
 │ hard rule: lossy never larger than lossless                 │
 └─────────────────────────────────────────────────────────────┘
 src-tauri: starts the same server on 127.0.0.1:<random> and opens a webview to it.
```

## Data flow and invariants
- Frames are `RgbaImage` at the canvas size; fully transparent pixels are `(0,0,0,0)`.
- Timeline = unique consecutive frames + durations in ticks (1 tick = 1/fps).
- APNG planner works on the decoder canvas; palette frames are RGBA whose pixels are palette colours, mapped
  back to indices at pack time (index 0 = transparent).
- Each output has a `note` (what the optimiser decided) and the report has `warnings`.

- The job list holds the only lasting reference to a job; dropping it (delete, discard, expiry) flips the job's `Cancel`.
- Animated inputs are decoded one frame at a time (`decode::each_frame`); only the fitted pictures are kept.
- Page files carry an ETag and `no-cache`, and the service worker asks the network first, so an update shows at once.
- A saved project is only set aside (`.old-<id>`) until its new version is in place; `Store::recover` tidies up at start.

## API
| Method | Path | Notes |
|---|---|---|
| POST | `/api/jobs` | multipart: `settings` (JSON) + ordered `frames` files → `{id}` |
| GET | `/api/jobs/{id}` | `{status: queued|running|done|error, progress, stage, error, report}` |
| GET | `/api/jobs/{id}/files/{name}` | one output (APNG served as `image/png`) |
| GET | `/api/jobs/{id}/zip` | all outputs of a job |
| GET | `/api/zip?ids=a,b` | several jobs, one folder each |
| DELETE | `/api/jobs/{id}` | forget a job; a running export stops at the next frame or encoding step and frees its place |
| DELETE | `/api/jobs/{id}/files/{name}` | drop one output (also from zips) |
| POST | `/api/jobs/{id}/discard` | public, idempotent; the page sends it on leave (beacon) so unsaved files are deleted |
| GET/POST | `/api/projects` | list / save a project (multipart `project` JSON + `frames`) |
| GET/POST/DELETE | `/api/projects/{id}` | open / overwrite / delete a saved project |
| GET | `/api/projects/{id}/frames/{n}` | one saved frame |
| GET | `/api/branding` | public: `{accent, accent_dark, icons, version}` |
| GET | `/api/branding/icons/{name}` | public: one replacement icon (SVG) |
| GET | `/api/branding/logo/{file}` | public: the uploaded app logo (SVG, PNG or WebP) |
| PUT/DELETE | `/api/branding` | admin: set the brand colours / reset everything |
| PUT/DELETE | `/api/branding/icons/{name}` | admin: upload a replacement SVG (≤ 64 KB, checked) / remove it |
| PUT/DELETE | `/api/branding/logo` | admin: upload the app logo (SVG checked like icons, PNG or WebP; ≤ 512 KB) / back to the built-in one |
| GET | `/api/info` | version, limits, `ttl_min`, `auth_required`, `accounts`, `signup`, `projects` (public) |
| GET | `/healthz` | `ok` (public) |

Auth: when `JANIMATE_TOKEN` is set, every `/api/*` route except `/api/info` needs
`Authorization: Bearer <token>` or `?token=<token>`.

Accounts (`crates/server/src/accounts.rs`, on when `JANIMATE_DATA_DIR` is set): users in `users.json`
(Argon2id hashes, written atomically, re-read when the file changes so `janimate user …` works while serving),
sessions in memory behind an HttpOnly SameSite=Strict cookie `fc_session` (7 days). The `auth` middleware
puts an `Identity` (Open / Token / User) on each request; jobs remember their owner and a member only sees
their own (others get 404); admins and the shared token see all. Public: `/api/info`, `/api/me`, `/api/login`,
`/api/logout`, `/api/register`, `/api/jobs/{id}/discard`. Admin only: `/api/users*` and changing `/api/branding*` (reading it is public).
Sign-up (`POST /api/register`, off with `JANIMATE_SIGNUP=0`) adds a member with `pending: true`; a pending user
cannot sign in (403 "waiting for an admin") until an admin sends `PATCH /api/users/{id} {"pending": false}`;
rejecting is `DELETE`. At most 50 sign-ups wait at once. Guards: no one can disable, demote or delete themselves, and the
last active admin cannot be removed. Five wrong passwords lock a username for 5 minutes.
The UI part is `web/accounts.js` (sign-in view, account menu, Users dashboard).

## Saved projects and temporary files
- `crates/server/src/storage.rs`: reads `/proc/self/mountinfo` once at start; an anonymous Docker volume, no volume or tmpfs sets
  `data_temporary` in `/api/info`, and admins see a warning.
- `crates/server/src/projects.rs`: with a data folder, a project is `projects/<owner>/<id>/project.json`
  (name + settings) plus `frames/00000.png…`. Owner is the user id, or `shared` with token/open access. Ids are
  32 hex chars checked before any path is built; saves are written to a temp folder and swapped in; quota per
  owner `JANIMATE_PROJECT_QUOTA_MB`. Without a data folder `web/projects.js` stores projects in IndexedDB.
- Generated files never go to disk. The reaper deletes a job `JANIMATE_TTL_MIN` after it finishes (any job after
  24 h); status JSON carries `expires_in`. When the page is hidden/closed, `web/cards.js` sends unsaved job ids to
  `/api/jobs/{id}/discard` with `sendBeacon`, and keeps them in localStorage to retry on the next visit.

## Security
Strict CSP (no inline script; `web/theme.js` runs before paint), COOP, Permissions-Policy, nosniff, DENY
framing. Cross-site POST/PATCH/DELETE are refused. Sign-in/user routes take ≤ 64 KB and at most 2 password
hashes run at once. Generated files are `Cache-Control: private, no-store`. See `.claude/rules/security.md`.

## Settings (JSON, all optional)
`name, fps, loop_count, quality (1–100, 100 = lossless), effort (1–3), formats [apng|webp|lottie|dotlottie],
width, height, scale_pct, fit (contain|cover|stretch), background ("#rrggbb" = flatten), max_colors,
dither (ordered|none), delta, dedupe, reverse, pingpong, target_kb, lottie_image (auto|png|jpeg|webp), lottie_detail (0 = auto, 1 = export size, 2, 3 …; pixels stored per canvas pixel), sizes [extra multipliers of the main size, e.g. 0.5], base_density (density of the main size, e.g. 3)`.
With `sizes`, every format is rendered at each size; file names get `@{n}x` when `base_density` is set,
otherwise `-{w}x{h}`. Outputs carry `width`/`height`.
