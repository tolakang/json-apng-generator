// The light/dark button in the top bar. theme.js sets the theme before the first paint.

import { $ } from './util.js';

const LS_THEME = 'janimate:theme';

export function currentTheme() {
  const root = document.documentElement;
  return root.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
}
// One button: it shows the theme you would switch to (a moon in light mode, a sun in dark mode).
export function showTheme() {
  const t = currentTheme(); const b = $('#theme-toggle'); if (!b) return;
  const next = t === 'dark' ? 'light' : 'dark';
  b.dataset.current = t; b.setAttribute('aria-label', `Switch to ${next} theme`); b.title = `Switch to ${next} theme`;
}
export function setTheme(t) {
  document.documentElement.dataset.theme = t;
  try { localStorage.setItem(LS_THEME, t); } catch { /* ignore */ }
  showTheme();
}
