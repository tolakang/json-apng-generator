// janimate branding: the brand colour and replacement icons an admin sets on the Branding page.
// Every icon in the app is an inline <svg data-icon="name">. When an admin uploads a replacement, the
// <svg> is hidden and a <span class="icon-mask"> takes its place: the uploaded SVG is used as a CSS mask
// painted with currentColor, so it keeps every highlight colour and can never run code.

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const LS_BRAND = 'janimate:brand';
export const DEFAULT_ACCENT = '#f0531c';
export const DEFAULT_ACCENT_DARK = '#ff6a3d';

/** Every replaceable icon: name → where it is used. Groups keep the Branding page easy to scan. */
export const ICONS = [
  ['App', [
    ['menu', 'Menu (☰)'], ['folder', 'Saved projects, choose folder'], ['sun', 'Light theme, white background'], ['moon', 'Dark theme, black background'],
    ['chevron-down', 'Menus and collapse'], ['shield', 'Admin option'], ['image', 'Card title'],
    ['save', 'Save'], ['duplicate', 'Duplicate, copy settings'], ['paste', 'Paste settings'], ['close', 'Close, remove, clear'],
  ]],
  ['Frames', [
    ['upload', 'Drop frames'], ['grid', 'Grid view'], ['list', 'List view'], ['more', 'Frame menu (⋮)'],
    ['eye', 'Preview a frame'], ['select', 'Select frames'], ['replace', 'Replace frames'], ['reset-order', 'Reset frame order'], ['trash', 'Delete'], ['plus', 'Add, zoom in'],
  ]],
  ['Preview', [
    ['play', 'Play'], ['pause', 'Pause'], ['loop', 'Loop'], ['loop-once', 'Play once'], ['loop-count', 'Play a set number of times'], ['minus', 'Zoom out'], ['fit-screen', 'Fit to box'], ['move', 'Move, scale & rotate'],
    ['checker', 'Checkerboard background'], ['download', 'Download'],
  ]],
  ['Settings', [
    ['link', 'Aspect ratio locked'], ['unlink', 'Aspect ratio unlocked'], ['file', 'File size optimizer'],
    ['play-backwards', 'Play backwards'], ['bounce', 'Bounce'], ['fill', 'Fill see-through areas'],
    ['colour-limit', 'Colour limit'], ['smooth-gradients', 'Smooth gradients'], ['store-changes', 'Store only what changes'],
    ['merge-frames', 'Merge repeated frames'], ['fit', 'Fit'], ['fit-contain', 'Fit: Contain'], ['fit-cover', 'Fit: Cover'],
    ['fit-stretch', 'Fit: Stretch'], ['lottie-images', 'Images inside Lottie'], ['estimate', 'Estimate sizes'],
  ]],
];

let brand = { accent: null, accent_dark: null, icons: {}, logo: null, editable: false, version: 0 };
const BUILTIN_LOGO = 'icons/icon.svg';
const originals = new Map(); // name → outerHTML of the built-in icon (for the Branding page)

/** Remember one built-in copy of each icon before any replacement hides it. */
function collectOriginals(root) {
  for (const svg of $$('svg[data-icon]', root)) if (!originals.has(svg.dataset.icon)) originals.set(svg.dataset.icon, svg.outerHTML);
  for (const t of $$('template', root)) collectOriginals(t.content);
}

/** Dark mode gets a lighter version of the brand colour unless the admin set one. */
function lighter(hex) { return `color-mix(in srgb, ${hex} 78%, #ffffff)`; }

export function applyColors(b = brand) {
  const root = document.documentElement.style;
  if (b.accent) root.setProperty('--brand-light', b.accent); else root.removeProperty('--brand-light');
  if (b.accent_dark) root.setProperty('--brand-dark', b.accent_dark); else root.removeProperty('--brand-dark');
  if (b.accent && !b.accent_dark) root.setProperty('--brand-dark-auto', lighter(b.accent)); else root.removeProperty('--brand-dark-auto');
}

function swap(svg, url) {
  let mask = svg.previousElementSibling;
  if (!(mask && mask.classList.contains('icon-mask') && mask.dataset.for === svg.dataset.icon)) {
    mask = document.createElement('span');
    mask.dataset.for = svg.dataset.icon;
    mask.setAttribute('aria-hidden', 'true');
    svg.before(mask);
  }
  mask.className = `icon-mask ${svg.getAttribute('class') || ''}`.trim();
  const w = svg.getAttribute('width'); const h = svg.getAttribute('height');
  if (w) mask.style.width = `${w}px`;
  if (h) mask.style.height = `${h}px`;
  mask.style.setProperty('--icon-url', `url("${url}")`);
  svg.classList.add('icon-replaced');
}

function unswap(svg) {
  const mask = svg.previousElementSibling;
  if (mask?.classList.contains('icon-mask') && mask.dataset.for === svg.dataset.icon) mask.remove();
  svg.classList.remove('icon-replaced');
}

/** Put replacement icons in place under `root` (and take back ones that were reset). */
export function applyIcons(root = document) {
  for (const svg of $$('svg[data-icon]', root)) {
    if (svg.closest('.brand-icons')) continue; // the Branding page shows both versions itself
    const url = brand.icons[svg.dataset.icon];
    if (url) swap(svg, url); else if (svg.classList.contains('icon-replaced')) unswap(svg);
  }
}

function remember(b) { try { localStorage.setItem(LS_BRAND, JSON.stringify({ accent: b.accent, accent_dark: b.accent_dark, logo: b.logo || null })); } catch { /* private mode */ } }

/** The app logo: top bar, sign-in dialogs and the browser tab icon. Only our own /api/branding/logo URLs are used. */
export function applyLogo(url = brand.logo) {
  const src = typeof url === 'string' && url.startsWith('/api/branding/logo/') ? url : BUILTIN_LOGO;
  for (const img of $$('img.app-logo')) if (img.getAttribute('src') !== src) img.src = src;
  const fav = $('#favicon');
  if (fav && fav.getAttribute('href') !== src) { fav.href = src; fav.type = /\.png\b/.test(src) ? 'image/png' : /\.webp\b/.test(src) ? 'image/webp' : 'image/svg+xml'; }
}

function setBrand(b) {
  brand = { ...brand, ...b, icons: b.icons || {}, logo: b.logo || null };
  applyColors(); remember(brand); applyIcons(); applyLogo();
}

/** Load branding, apply it, and keep new parts of the page (frame tiles, results) branded too. */
export async function initBranding() {
  collectOriginals(document);
  try { applyLogo(JSON.parse(localStorage.getItem(LS_BRAND) || 'null')?.logo); } catch { /* private mode */ }
  new MutationObserver((list) => {
    if (!Object.keys(brand.icons).length) return;
    for (const m of list) for (const n of m.addedNodes) if (n.nodeType === 1 && !n.classList.contains('icon-mask')) applyIcons(n.matches?.('svg[data-icon]') ? n.parentElement : n);
  }).observe(document.body, { childList: true, subtree: true });
  try { setBrand(await (await fetch('/api/branding', { credentials: 'same-origin' })).json()); } catch { /* offline: built-in look */ }
  return brand;
}

/* ---------- Branding page (admins) ---------- */

async function call(path, opts = {}) {
  const res = await fetch(path, { credentials: 'same-origin', ...opts });
  if (!res.ok) throw new Error((await res.text()) || `HTTP ${res.status}`);
  return res.json();
}

function showError(msg) { const el = $('#brand-error'); el.textContent = msg || ''; el.hidden = !msg; }
function flash(msg) { const el = $('#brand-saved'); el.textContent = msg; el.hidden = false; clearTimeout(flash.t); flash.t = setTimeout(() => { el.hidden = true; }, 2500); }

function renderColors() {
  const a = brand.accent || DEFAULT_ACCENT; const d = brand.accent_dark || '';
  $('#brand-accent').value = a; $('#brand-accent-hex').value = a;
  $('#brand-dark').value = d || DEFAULT_ACCENT_DARK; $('#brand-dark-hex').value = d;
  $('#brand-dark-hex').placeholder = brand.accent ? 'Auto (lighter brand colour)' : DEFAULT_ACCENT_DARK;
  $('#brand-dark-row').classList.toggle('auto', !d);
}

function renderIcons() {
  const box = $('#brand-icons');
  box.innerHTML = ICONS.map(([group, items]) => `
    <section class="brand-group"><h3 class="sec-title">${esc(group)}</h3><ul class="brand-icons">${items.map(([name, label]) => {
      const url = brand.icons[name];
      const preview = url ? `<span class="icon-mask big" style="--icon-url:url('${esc(url)}')"></span>` : (originals.get(name) || '');
      return `<li class="brand-icon${url ? ' custom' : ''}" data-name="${esc(name)}">
        <span class="bi-preview" aria-hidden="true">${preview}</span>
        <span class="bi-text"><strong>${esc(label)}</strong><small>${esc(name)}${url ? ' · custom' : ''}</small></span>
        <span class="bi-actions">
          <button type="button" class="btn small" data-upload><span>${url ? 'Change' : 'Upload SVG'}</span></button>
          ${url ? '<button type="button" class="btn small ghost" data-reset><span>Reset</span></button>' : ''}
        </span>
      </li>`;
    }).join('')}</ul></section>`).join('');
}

function renderLogo() {
  const custom = !!brand.logo;
  $('#brand-logo-state').textContent = custom ? 'Your logo' : 'Built-in logo';
  $('#brand-logo-upload span').textContent = custom ? 'Change' : 'Upload logo';
  $('#brand-logo-reset').hidden = !custom;
}

function render() { renderLogo(); renderColors(); renderIcons(); }

async function uploadLogo(file) {
  showError('');
  if (!file) return;
  if (!/\.(svg|png|webp)$/i.test(file.name) && !/^image\/(svg\+xml|png|webp)$/.test(file.type)) { showError('Choose an SVG, PNG or WebP file.'); return; }
  if (file.size > 512 * 1024) { showError(`That file is ${Math.round(file.size / 1024)} KB; logos can be up to 512 KB.`); return; }
  try {
    setBrand(await call('/api/branding/logo', { method: 'PUT', headers: { 'Content-Type': file.type || 'application/octet-stream' }, body: file }));
    renderLogo(); flash('Logo replaced');
  } catch (e) { showError(e.message); }
}

async function saveColors() {
  showError('');
  const accent = $('#brand-accent-hex').value.trim(); const dark = $('#brand-dark-hex').value.trim();
  try {
    setBrand(await call('/api/branding', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ accent: accent || null, accent_dark: dark || null }) }));
    render(); flash('Colours saved');
  } catch (e) { showError(e.message); }
}

let uploadFor = null;
async function uploadIcon(file) {
  showError('');
  if (!file || !uploadFor) return;
  if (!/\.svg$/i.test(file.name) && file.type !== 'image/svg+xml') { showError('Choose an .svg file.'); return; }
  try {
    setBrand(await call(`/api/branding/icons/${encodeURIComponent(uploadFor)}`, { method: 'PUT', headers: { 'Content-Type': 'image/svg+xml' }, body: await file.text() }));
    renderIcons(); flash('Icon replaced');
  } catch (e) { showError(e.message); }
}

/** Wire the Branding page once; `load()` refreshes it each time it opens. */
export function initBrandingPage() {
  const pick = $('#brand-file');
  const sync = (from, to) => { $(from).addEventListener('input', () => { $(to).value = $(from).value; }); };
  sync('#brand-accent', '#brand-accent-hex'); sync('#brand-dark', '#brand-dark-hex');
  // live preview while choosing, saved with the button
  const preview = () => applyColors({ accent: $('#brand-accent-hex').value.trim() || null, accent_dark: $('#brand-dark-hex').value.trim() || null });
  for (const id of ['#brand-accent', '#brand-accent-hex', '#brand-dark', '#brand-dark-hex']) $(id).addEventListener('input', preview);
  $('#brand-dark').addEventListener('input', () => $('#brand-dark-row').classList.remove('auto'));
  $('#brand-dark-auto').addEventListener('click', () => { $('#brand-dark-hex').value = ''; $('#brand-dark-row').classList.add('auto'); preview(); });
  $('#brand-save').addEventListener('click', saveColors);
  $('#brand-reset-all').addEventListener('click', async () => {
    if (!window.confirm('Go back to the built-in logo, colours and icons? Your logo and replaced icons are deleted.')) return;
    try { setBrand(await call('/api/branding', { method: 'DELETE' })); render(); flash('Back to the built-in look'); } catch (e) { showError(e.message); }
  });
  $('#brand-icons').addEventListener('click', async (e) => {
    const li = e.target.closest('[data-name]'); if (!li) return;
    if (e.target.closest('[data-upload]')) { uploadFor = li.dataset.name; pick.value = ''; pick.click(); return; }
    if (e.target.closest('[data-reset]')) {
      try { setBrand(await call(`/api/branding/icons/${encodeURIComponent(li.dataset.name)}`, { method: 'DELETE' })); renderIcons(); flash('Icon reset'); } catch (err) { showError(err.message); }
    }
  });
  pick.addEventListener('change', () => uploadIcon(pick.files[0]));
  const logoPick = $('#brand-logo-file');
  $('#brand-logo-upload').addEventListener('click', () => { logoPick.value = ''; logoPick.click(); });
  logoPick.addEventListener('change', () => uploadLogo(logoPick.files[0]));
  $('#brand-logo-reset').addEventListener('click', async () => {
    try { setBrand(await call('/api/branding/logo', { method: 'DELETE' })); renderLogo(); flash('Logo reset'); } catch (e) { showError(e.message); }
  });
}

export async function loadBrandingPage() {
  showError('');
  try { setBrand(await (await fetch('/api/branding', { credentials: 'same-origin' })).json()); } catch { /* keep what we have */ }
  render();
}
