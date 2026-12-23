// janimate web UI: starts the page. Dependency-free ES modules, no build step.

import { initAccounts } from './accounts.js';
import { api, askToken, getToken } from './api.js';
import { initBranding } from './brand.js';
import { addCard, clearTemporaryFiles, discardLeftovers } from './cards.js';
import { openProjects } from './projects-dialog.js';
import { projectStore } from './projects.js';
import { LS_COPIED, app, cards, readCopied } from './state.js';
import { currentTheme, setTheme, showTheme } from './theme-button.js';
import { $ } from './util.js';

function setStatus(state, text) {
  const el = $('#server-dot'); el.dataset.state = state; $('.status-text', el).textContent = text;
}

async function boot() {
  $('#theme-toggle').onclick = () => setTheme(currentTheme() === 'dark' ? 'light' : 'dark');
  matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', showTheme);
  showTheme();
  $('#open-projects').onclick = () => openProjects();
  $('#menu-projects').onclick = () => openProjects();
  window.addEventListener('pagehide', clearTemporaryFiles);
  window.addEventListener('storage', (e) => { if (e.key === LS_COPIED) { readCopied(); cards.forEach((c) => c.applyPaste()); } });
  discardLeftovers();
  setInterval(() => cards.forEach((c) => c.tickExpiry()), 30000);
  addCard();
  initBranding();
  await initAccounts({
    // The next person on this browser must not see the previous person's frames or files.
    onSignedOut: () => { cards.splice(0).forEach((c) => c.destroy()); addCard(); },
  });
  try {
    app.info = await (await fetch('/api/info')).json();
    $('#server-info').textContent = `janimate ${app.info.version} · ${app.info.max_jobs} parallel job${app.info.max_jobs === 1 ? '' : 's'} · uploads up to ${app.info.max_upload_mb} MB`;
    setStatus('ok', app.info.accounts ? 'Online' : app.info.auth_required ? 'Online · token' : 'Online');
    app.store = projectStore(app.info, api);
    $('#storage-warn').hidden = !app.info.data_temporary; // shown to admins only (see .is-admin in styles.css)
    // With accounts, saved projects live in the account menu; without, the folder button stays in the top bar.
    $('#open-projects').hidden = !app.store || !!app.info.accounts;
    $('#menu-projects').hidden = !app.store;
    cards.forEach((c) => c.updateSave());
    if (app.info.auth_required && !app.info.accounts && !getToken()) await askToken();
  } catch {
    $('#server-info').textContent = 'Server not reachable';
    setStatus('err', 'Offline');
  }
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
}

boot();
