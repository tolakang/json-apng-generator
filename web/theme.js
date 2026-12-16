// Runs before first paint (a file, not inline, so the CSP can forbid inline scripts).
try {
  // The app was called FrameCraft: carry its saved settings, token and theme over to the new names once.
  for (const k of ['theme', 'last-settings', 'token', 'discard']) {
    const old = localStorage.getItem(`framecraft:${k}`);
    if (old !== null) { if (localStorage.getItem(`janimate:${k}`) === null) localStorage.setItem(`janimate:${k}`, old); localStorage.removeItem(`framecraft:${k}`); }
  }
  // Apply the saved theme to avoid a flash.
  const t = localStorage.getItem('janimate:theme'); if (t) document.documentElement.dataset.theme = t;
  // Brand colours from the last visit, so the page does not flash orange before /api/branding answers.
  const b = JSON.parse(localStorage.getItem('janimate:brand') || 'null'); const st = document.documentElement.style;
  const hex = (v) => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);
  if (b && hex(b.accent)) { st.setProperty('--brand-light', b.accent); if (!hex(b.accent_dark)) st.setProperty('--brand-dark-auto', `color-mix(in srgb, ${b.accent} 78%, #ffffff)`); }
  if (b && hex(b.accent_dark)) st.setProperty('--brand-dark', b.accent_dark);
} catch (_) { /* private mode */ }
