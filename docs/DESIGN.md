# janimate design system

Quiet, precise and tool-first, inspired by the minimalist creative-tech style of ExodeUI's tools pages
(not copied from it). It uses white surfaces, hairline borders, near-black primary actions and one warm
accent colour.

All values are tokens at the top of `web/styles.css`, so components never hard-code colours or sizes.

| Group | Tokens | Notes |
|---|---|---|
| Colour | `--bg --bg-subtle --surface --surface-2 --surface-3 --text --text-2 --muted --border --border-strong` | Dark theme overrides the same names |
| Accent | `--accent` (#f0531c light / #ff6a3d dark), `--accent-soft` | Focus rings, link toggle, progress, hero emphasis only |
| Actions | `--primary --primary-hover --primary-ink` | Near-black in light mode, near-white in dark mode |
| States | `--ok --warn --err` | Only for real states (done, warnings, errors) |
| Type | `--font` (Inter/Geist → system-ui), `--mono`, `--fs-xs … --fs-hero`, `--fw-*` | Mono is used for numbers: sizes, fps, frame index |
| Space | `--s1 … --s12` (4 px grid), `--maxw` 1240 px | |
| Shape | `--r-sm 8 · --r-md 10 · --r-lg 14 · --r-xl 18 · --r-pill` | Cards use xl, controls md |
| Depth | `--shadow-sm --shadow-md --shadow-pop` | Borders do the work; shadows stay faint |
| Motion | `--ease`, `--t-fast 120 · --t 180 · --t-slow 260 ms` | `prefers-reduced-motion` turns all motion off |

Components:
- **Buttons:** `.btn` (secondary), `.btn.primary`, `.btn.ghost` (tertiary), plus `.danger`, `.small`,
  `.icon` and `.icon-sm`.
- **Controls:**
  - `.seg` / `.seg-btn` is the segmented control.
  - `.chip` is a shortcut button.
  - `.formats label` makes the output formats selectable chips.
  - `.link` is the aspect-ratio lock.
  - `.unit-input` pairs a number with its unit.
- **Layout:**
  - `.topbar`, `.hero`, and `.card` with `.card-head` and `.card-body`.
  - Settings sections are a `fieldset` with a hairline and a small uppercase legend.
  - `.advanced` is the collapsible section.
  - `.radio-seg` is a segmented control built from radio buttons (keeps form values); used instead of
    dropdowns everywhere.
  - `.opt-box` groups option rows; each row has an `.opt-icon`.
  - `.view-seg` (grid/list) and `.size-seg` (S/M/L) switch the frame view.
- **Accounts:** `.auth-card` (sign-in, sign-up, request sent) with `.link-btn` switches, `.menu` account menu,
  `.tiles`/`.tile` stats, `.users-table` (cards on phones), `.nav-badge` for waiting sign-ups,
  `tr.is-pending` rows.
- **Feedback:** `.pill[data-state]`, `.progress`, `.warn`, `.error`, `.form-error`, `.gen-hint`,
  `.size-caption`, `.expiry` (when generated files are deleted).

Rules:
- Use only the accent colour for focus and active emphasis.
- Use no gradients or decorative blocks.
- Every control has a visible focus ring, which is `!important` so component shadows can't hide it.
- Interactive targets are at least 40 px on touch screens.
- Prefer labelled buttons over bare icons, and button groups over dropdowns.
- Phone order inside a card: frames → preview → settings → Generate → generated files.
- The name is written `janimate`, all lowercase.
