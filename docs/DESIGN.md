# janimate design system

Quiet, precise and tool-first, inspired by the minimalist creative-tech style of ExodeUI's tools pages
(not copied from it). It uses white surfaces, hairline borders, near-black primary actions and one warm
accent colour.

All values are tokens at the top of `web/styles.css`, so components never hard-code colours or sizes.

| Group | Tokens | Notes |
|---|---|---|
| Colour | `--bg --bg-subtle --surface --surface-2 --surface-3 --text --text-2 --muted --border --border-strong` | Dark theme overrides the same names |
| Accent | `--accent` (#f0531c light / #ff6a3d dark), `--accent-soft` | Focus rings, active choices, progress, hero emphasis. An admin can change it on the Branding page (`--brand-light`, `--brand-dark`) |
| Card parts | `--well` (card body backdrop), `--card-in` (settings cards), `--card-media` (frames + preview), `--card-out` (generated files), `--part-gap` (40 px, 28 px on phones) | Each part of a card has its own background so they read apart |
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
  - `.view-seg` (grid/list) switches the frame view.
  - A card body has three parts, each with an uppercase `.part-title` outside its box:
    **Frames & preview** (`.workspace`: frames left, preview right on desktop; preview first on phones),
    **Outputs** (`.settings`: Formats, Dimensions & scaling and Playback on the left, Compression & file size
    on the right, Advanced options across, then the Export row) and **Generated files** (`.outputs`).
    A hairline and `--part-gap` separate the parts.
  - Advanced options: Fit pictures on the left; on the right the switches as pills in three groups, Frame order,
    Colours and Smaller files (one column on phones). "Images inside Lottie" sits in Formats and shows only when
    Lottie JSON or dotLottie is chosen, because both keep pictures inside.
  - `.choices` / `.choice` are the pills, for a choice (radio, `aria-pressed`) or a switch (checkbox): near-black with
    text and icon in brand colour when on; in dark mode near-white with black text and icon (`--on-text`). A pill with an icon keeps it; a text-only pill gets a tick. `.choice.plain` has no
    tick (short numbers); `.choice-field` is a pill with a field inside.
  - Frames: **Select** turns the thumbnails into checkboxes and swaps the buttons below for `.sel-bar`
    (count, Select all, Delete N). Delete, Clear and Replace leave an `.undo-bar` until the frames change again.
  - **Copy settings** sits beside the Outputs title; **Paste settings** shows only where it would change something.
- **Icons:** every icon `<svg>` has a `data-icon` name so the Branding page can replace it. A replaced icon is
  a `span.icon-mask` painted with `currentColor`. `template#icon-library` holds the icons app.js draws later.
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
- Phone order inside a card: preview → frames → outputs → Export → generated files.
- Choice chips (formats, Lottie images, export scales, quality) are near-black with brand-colour text and icon when on, and near-white with black text and icon in dark mode; Fit and optimizer tiles get the outline and a brand-colour label.
- Only show controls when they can be used: the drop box only with no frames, Cancel only while exporting.
- The name is written `janimate`, all lowercase.
