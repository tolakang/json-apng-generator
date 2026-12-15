// Apply the saved theme before first paint to avoid a flash (a file, not inline, so the CSP can forbid inline scripts).
try { const t = localStorage.getItem('framecraft:theme'); if (t) document.documentElement.dataset.theme = t; } catch (_) { /* private mode */ }
