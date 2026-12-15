# Architecture

```
            ┌──────────── web/ (ES modules, PWA) ────────────┐
 browser ──▶│ cards · drop/folder · strip · player · results │
            └───────────────┬────────────────────────────────┘
                            │ multipart POST /api/jobs, poll GET /api/jobs/{id}
 ┌──────────────────────────▼──────────────────────────────────┐
 │ crates/server (axum 0.8)                                    │
 │  auth (optional token) → semaphore(max_jobs) → spawn_blocking│
 │  + catch_unwind → in-memory store (TTL reaper, 500 max)     │
 │  rust-embed static UI · zip bundles · CLI `framecraft render`│
 └──────────────────────────┬──────────────────────────────────┘
                            │ render(files, settings, progress) -> Report
 ┌──────────────────────────▼──────────────────────────────────┐
 │ crates/core                                                 │
 │ prepare: probe → decode (rayon) → SVG@size | Lanczos fit →  │
 │          flatten → clean alpha → reverse/ping-pong → merge  │
 │ APNG:    exact palette | NeuQuant+Bayer vs true-colour(+key)│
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

## API
| Method | Path | Notes |
|---|---|---|
| POST | `/api/jobs` | multipart: `settings` (JSON) + ordered `frames` files → `{id}` |
| GET | `/api/jobs/{id}` | `{status: queued|running|done|error, progress, stage, error, report}` |
| GET | `/api/jobs/{id}/files/{name}` | one output (APNG served as `image/png`) |
| GET | `/api/jobs/{id}/zip` | all outputs of a job |
| GET | `/api/zip?ids=a,b` | several jobs, one folder each |
| DELETE | `/api/jobs/{id}` | forget a job |
| DELETE | `/api/jobs/{id}/files/{name}` | drop one output (also from zips) |
| POST | `/api/jobs/{id}/discard` | public, idempotent; the page sends it on leave (beacon) so unsaved files are deleted |
| GET/POST | `/api/projects` | list / save a project (multipart `project` JSON + `frames`) |
| GET/POST/DELETE | `/api/projects/{id}` | open / overwrite / delete a saved project |
| GET | `/api/projects/{id}/frames/{n}` | one saved frame |
| GET | `/api/info` | version, limits, `auth_required`, `accounts`, `projects` (public) |
| GET | `/healthz` | `ok` (public) |

Auth: when `FRAMECRAFT_TOKEN` is set, every `/api/*` route except `/api/info` needs
`Authorization: Bearer <token>` or `?token=<token>`.

Accounts (`crates/server/src/accounts.rs`, on when `FRAMECRAFT_DATA_DIR` is set): users in `users.json`
(Argon2id hashes, written atomically, re-read when the file changes so `framecraft user …` works while serving),
sessions in memory behind an HttpOnly SameSite=Strict cookie `fc_session` (7 days). The `auth` middleware
puts an `Identity` (Open / Token / User) on each request; jobs remember their owner and a member only sees
their own (others get 404); admins and the shared token see all. Public: `/api/info`, `/api/me`, `/api/login`,
`/api/logout`. Admin only: `/api/users*`. Guards: no one can disable, demote or delete themselves, and the
last active admin cannot be removed. Five wrong passwords lock a username for 5 minutes.
The UI part is `web/accounts.js` (sign-in view, account menu, Users dashboard).

## Settings (JSON, all optional)
`name, fps, loop_count, quality (1–100, 100 = lossless), effort (1–3), formats [apng|webp|lottie|dotlottie],
width, height, scale_pct, fit (contain|cover|stretch), background ("#rrggbb" = flatten), max_colors,
dither (ordered|none), delta, dedupe, reverse, pingpong, target_kb, lottie_image (auto|png|jpeg|webp), sizes [extra multipliers of the main size, e.g. 0.5]`.
With `sizes`, every format is rendered at each size and file names get `-{w}x{h}`; outputs carry `width`/`height`.
