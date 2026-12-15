// Runs before first paint (a file, not inline, so the CSP can forbid inline scripts).
try {
  // The app was called FrameCraft: carry its saved settings, token and theme over to the new names once.
  for (const k of ['theme', 'last-settings', 'token', 'discard']) {
    const old = localStorage.getItem(`framecraft:${k}`);
    if (old !== null) { if (localStorage.getItem(`janimate:${k}`) === null) localStorage.setItem(`janimate:${k}`, old); localStorage.removeItem(`framecraft:${k}`); }
  }
  // Apply the saved theme to avoid a flash.
  const t = localStorage.getItem('janimate:theme'); if (t) document.documentElement.dataset.theme = t;
} catch (_) { /* private mode */ }
