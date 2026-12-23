// janimate web UI. Dependency-free ES module, no build step. The vendored dotLottie player
// (web/vendor/dotlottie-web, MIT) is lazy-loaded only when a Lottie output is previewed.

import { initAccounts, sessionEnded, accountsOn } from './accounts.js';
import { projectStore } from './projects.js';
import { initBranding } from './brand.js';

const LS_SETTINGS = 'janimate:last-settings';
const LS_COPIED = 'janimate:copied-settings';
const LS_TOKEN = 'janimate:token';
const LS_THEME = 'janimate:theme';
const DOTLOTTIE_URL = new URL('vendor/dotlottie-web/index.js', import.meta.url).href;
const DOTLOTTIE_WASM = new URL('vendor/dotlottie-web/dotlottie-player.wasm', import.meta.url).href;

const PRESETS = {
  'mobile-tiny': { quality: 55, effort: 3, max_colors: 96 },
  balanced: { quality: 80, effort: 2, max_colors: null },
  high: { quality: 92, effort: 3, max_colors: null },
  lossless: { quality: 100, effort: 3, max_colors: null },
};
const DEFAULTS = {
  preset: 'balanced', formats: ['apng', 'webp', 'dotlottie'], quality: 80, fps: 24, loop_count: 1, effort: 2,
  width: null, height: null, scale_pct: null, fit: 'contain', target_kb: null, max_colors: null, dither: 'ordered',
  lottie_image: 'auto', lottie_detail: 0, delta: true, dedupe: true, reverse: false, pingpong: false, flatten: false, background: '#ffffff',
  sizes: '', scale_unit: 'pct', lock_aspect: true, thumb: 'm', frames_view: 'grid', base_density: 1, densities: [], skip_main: false,
};
// Fields that do not change encoding quality, so editing them keeps the chosen preset.
const NON_PRESET = ['paste', 'lottie_detail', 'limit_size', 'base', 'density', 'preset', 'fmt', 'loop_count', 'fps', 'width', 'height', 'scale', 'scale_unit', 'sizes', 'fit', 'flatten', 'background', 'reverse', 'pingpong'];
// Kept on each card when settings are pasted: how this person looks at frames, not what is exported.
const VIEW_ONLY = ['thumb', 'frames_view'];
const EXPORT_KEYS = Object.keys(DEFAULTS).filter((k) => !VIEW_ONLY.includes(k));
const FMT_LABEL = { apng: 'APNG', webp: 'WebP', dotlottie: 'dotLottie', lottie: 'Lottie JSON' };
const IMG_EXT = /\.(png|jpe?g|gif|webp|bmp|tiff?|ico|tga|qoi|pnm|ppm|pgm|pbm|pam|svg)$/i;
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const fmtMs = (ms) => ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} s`;
/**
 * Extra export sizes as typed → tokens: "0.5, 25%, 2x" are scales, "W90" / "90px wide" a width and "H200" a height
 * in pixels. Invalid parts are dropped. Tokens are kept as text ("0.5", "w90"), so a width stays that width when
 * the main size changes.
 */
const parseSizes = (txt) => String(txt || '').toLowerCase()
  .replace(/\b(w|h)(?:idth|eight)?\s*[:=]?\s*(\d+)\s*(?:px)?/g, ' $1$2 ')
  .replace(/(^|[\s,])(\d+)\s*(?:px)?\s*(w|h)(?:ide|idth|igh|eight)?\b/g, '$1$3$2 ')
  .split(/[,\s]+/).filter(Boolean).map((t) => {
    if (/^[wh]\d+$/.test(t)) { const v = Number(t.slice(1)); return v >= 1 && v <= MAX_SIDE ? `${t[0]}${v}` : null; }
    if (!/^@?\d*\.?\d+[%x×]?$/.test(t)) return null;
    const v = parseFloat(t.replace('@', '')) / (t.endsWith('%') ? 100 : 1);
    return v > 0 && v <= 4 ? String(+v.toFixed(4)) : null;
  }).filter(Boolean);
/** A size token as a multiplier of the main size; pixel sizes need the frames to be known. */
const sizeFactor = (t, want) => (t[0] === 'w' ? want && Number(t.slice(1)) / want[0] : t[0] === 'h' ? want && Number(t.slice(1)) / want[1] : Number(t));
const sizeLabel = (t) => (/^[wh]/.test(t) ? `${t[0].toUpperCase()} ${t.slice(1)} px` : `${t}x`);
const fmtBytes = (n) => n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(2)} MB`;
// Consecutive frames looked at for the size estimate (see estimate.js).
const ESTIMATE_SAMPLE = 4;
/** Move & scale of a card: scale around the centre, x/y as fractions of the output size. */
const normPlace = (p) => {
  const n = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
  let r = ((n(p?.rotate, 0) % 360) + 360) % 360; if (r > 180) r -= 360;
  return { scale: Math.min(20, Math.max(0.05, n(p?.scale, 1))), x: Math.min(2, Math.max(-2, n(p?.x, 0))), y: Math.min(2, Math.max(-2, n(p?.y, 0))), rotate: Math.round(r * 10) / 10 };
};
/** Longest side of an output; bigger sizes shrink in proportion, as the server does. */
const MAX_SIDE = 4096;
const limitSize = (w, h) => { const k = Math.min(1, MAX_SIDE / Math.max(w, h)); return [w, h].map((v) => Math.max(1, Math.round(v * k))); };
const isIdentityPlace = (p) => Math.abs(p.scale - 1) < 1e-4 && Math.abs(p.x) < 1e-5 && Math.abs(p.y) < 1e-5 && Math.abs(p.rotate || 0) < 1e-3;
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let info = { max_jobs: 2, auth_required: false, max_upload_mb: 200 };
let store = null; // saved projects (server or this browser), set in init()
const cards = [];
let seq = 0;

/* ---------- storage ---------- */
function loadSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(LS_SETTINGS) || '{}');
    // Loop used to start on; it now starts off. Settings saved before that change start off once too.
    if (!saved.loop_v2) { delete saved.loop_count; saved.loop_v2 = true; }
    return { ...DEFAULTS, ...saved };
  } catch { return { ...DEFAULTS, loop_v2: true }; }
}
function saveSettings(s) { try { localStorage.setItem(LS_SETTINGS, JSON.stringify(s)); } catch { /* private mode */ } }
/** Export settings copied from a card: { from, settings }. Kept in this browser, so other tabs can paste them too. */
let copied = null;
function readCopied() { try { const c = JSON.parse(localStorage.getItem(LS_COPIED)); copied = c?.settings && Array.isArray(c.settings.formats) ? c : null; } catch { copied = null; } }
readCopied();
const getToken = () => { try { return localStorage.getItem(LS_TOKEN) || ''; } catch { return ''; } };

/* ---------- API ---------- */
async function api(path, opts = {}) {
  const headers = new Headers(opts.headers || {});
  const token = getToken();
  if (token) headers.set('Authorization', `Bearer ${token}`);
  const res = await fetch(path, { ...opts, headers });
  if (res.status === 401) {
    if (accountsOn()) { sessionEnded(); throw new Error('Please sign in again'); }
    await askToken();
    if (getToken() && getToken() !== token) return api(path, opts);
    throw new Error('Access token required');
  }
  if (!res.ok) throw new Error((await res.text()) || `HTTP ${res.status}`);
  return res;
}
const withToken = (url) => { const t = getToken(); return t ? `${url}${url.includes('?') ? '&' : '?'}token=${encodeURIComponent(t)}` : url; };

function askToken() {
  const dlg = $('#token-dialog');
  const input = $('#token-input');
  input.value = getToken();
  return new Promise((resolve) => {
    dlg.addEventListener('close', () => {
      if (dlg.returnValue === 'ok' && input.value.trim()) localStorage.setItem(LS_TOKEN, input.value.trim());
      resolve();
    }, { once: true });
    dlg.showModal();
  });
}

/* ---------- file intake (files, folders, drag & drop) ---------- */
async function entriesToFiles(items) {
  const out = [];
  const walk = async (entry, prefix = '') => {
    if (!entry) return;
    if (entry.isFile) {
      const f = await new Promise((res, rej) => entry.file(res, rej));
      if (IMG_EXT.test(f.name)) out.push(f);
    } else if (entry.isDirectory) {
      const reader = entry.createReader();
      let batch;
      do {
        batch = await new Promise((res, rej) => reader.readEntries(res, rej));
        for (const e of batch) await walk(e, `${prefix}${entry.name}/`);
      } while (batch.length);
    }
  };
  const entries = [...items].map((i) => (i.webkitGetAsEntry ? i.webkitGetAsEntry() : null));
  if (entries.some(Boolean)) {
    for (const e of entries) await walk(e);
    return out;
  }
  return [...items].map((i) => i.getAsFile()).filter((f) => f && IMG_EXT.test(f.name));
}

/* ---------- Card ---------- */
class Card {
  constructor(init = {}) {
    this.id = `c${++seq}`;
    this.frames = []; // {file, url, order}: order = place at import, so Reset order can undo any dragging
    this.imported = 0;
    this.settings = { ...loadSettings(), ...(init.settings || {}) };
    // Move & scale belongs to this card's frames, so it is kept apart from the remembered default settings.
    this.place = normPlace(init.settings?.place); delete this.settings.place;
    this.settings.scale_pct = null; // Scale was removed from the UI; Export scales and Width/Height cover it
    this.status = 'empty';
    this.job = null;
    this.report = null;
    this.projectId = init.projectId || null; // set once saved; Save then updates the same project
    this.dirty = !init.projectId;
    this.expiresAt = 0;
    this.player = { i: 0, playing: false, imgs: [], durs: null, last: 0, acc: 0 };
    this.sourceImgs = []; this.view = { tab: 'source', mode: 'frames' }; this.zoom = 'fit'; this.decoded = new Map();
    this.lite = new Map(); // File → small copy of a big frame, for the preview only (see makeLite)
    this.el = $('#card-tpl').content.firstElementChild.cloneNode(true);
    this.el.id = this.id;
    $('.name', this.el).value = init.name || `animation-${seq}`;
    this.wire();
    this.writeForm();
    this.applyPlace();
    if (init.frames) { this.addFiles(init.frames.map((f) => f.file), false); init.frames.forEach((f, k) => { this.frames[k].order = f.order; }); this.imported = Math.max(0, ...init.frames.map((f) => f.order)); }
    if (init.files) {
      this.addFiles(init.files, false);
      // A saved project remembers the import order, so Reset order still works after reopening it.
      const io = init.settings?.import_order;
      if (Array.isArray(io) && io.length === this.frames.length) {
        this.frames.forEach((f, k) => { f.order = Number(io[k]) || 0; });
        this.imported = Math.max(this.imported, ...this.frames.map((f) => f.order)); // frames added later go last
      }
    }
    delete this.settings.import_order;
    if (init.projectId) this.dirty = false;
    this.update();
  }

  markDirty() { if (!this.dirty) { this.dirty = true; this.updateSave(); } }

  updateSave() {
    const b = $('.save-project', this.el);
    b.hidden = !store;
    const saved = !!this.projectId && !this.dirty;
    b.classList.toggle('saved', saved);
    $('.save-label', b).textContent = saved ? 'Saved' : this.projectId ? 'Save changes' : 'Save';
    b.disabled = !this.frames.length || this.saving;
    b.setAttribute('aria-label', saved ? 'Saved' : 'Save project');
  }

  async saveProject() {
    if (!store || !this.frames.length) return;
    this.saving = true; this.updateSave();
    const b = $('.save-project', this.el); $('.save-label', b).textContent = 'Saving…';
    try {
      const { settings } = this;
      const out = await store.save({ id: this.projectId, name: this.name, settings: { ...settings, place: this.place, import_order: this.frames.map((f) => f.order) }, files: this.frames.map((f) => f.file) });
      this.projectId = out.id; this.dirty = false;
    } catch (e) { this.showError(`Could not save: ${e.message}`); }
    this.saving = false; this.updateSave();
  }

  copySettings() {
    copied = { from: this.name, settings: Object.fromEntries(EXPORT_KEYS.map((k) => [k, this.settings[k]])) };
    try { localStorage.setItem(LS_COPIED, JSON.stringify(copied)); } catch { /* private mode: still works in this tab */ }
    copied = JSON.parse(JSON.stringify(copied)); // a copy, so later edits here do not change it
    cards.forEach((c) => c.applyPaste()); this.flash('.copy-set', 'Copied');
  }

  pasteSettings() {
    if (!copied) return;
    for (const k of EXPORT_KEYS) if (k in copied.settings) this.settings[k] = JSON.parse(JSON.stringify(copied.settings[k]));
    this.loopTimes = false;
    this.flash('.paste-set', 'Pasted');
    this.writeForm(); this.readForm({ name: 'paste' }); this.draw(); this.applyPlace();
  }

  /** Paste shows only when it would change something on this card. */
  applyPaste() {
    const b = $('.paste-set', this.el); if (b.classList.contains('flash')) return;
    b.hidden = !copied || EXPORT_KEYS.every((k) => !(k in copied.settings) || JSON.stringify(copied.settings[k]) === JSON.stringify(this.settings[k]));
    if (copied) b.title = `Use the export settings copied from “${copied.from}”`;
  }

  /** Say on the button itself that it worked. */
  flash(sel, text) {
    const b = $(sel, this.el); const t = $('span:last-child', b); if (b.classList.contains('flash')) return;
    const was = t.textContent; b.classList.add('flash'); t.textContent = text;
    setTimeout(() => { b.classList.remove('flash'); t.textContent = was; this.applyPaste(); }, 1400);
  }

  get name() { return $('.name', this.el).value.trim() || 'animation'; }

  wire() {
    const el = this.el;
    // label/input association
    $$('.field', el).forEach((f) => {
      const input = f.querySelector('input,select');
      const label = f.querySelector('label');
      if (input && label) { input.id = `${this.id}-${input.name}`; label.htmlFor = input.id; }
    });
    $('.collapse', el).onclick = (e) => {
      const c = el.classList.toggle('collapsed');
      e.currentTarget.setAttribute('aria-expanded', String(!c));
      e.currentTarget.setAttribute('aria-label', c ? 'Expand card' : 'Collapse card');
    };
    $('.dup', el).onclick = () => addCard({ name: `${this.name}-copy`, settings: { ...this.settings, place: this.place }, frames: this.frames }, this);
    $('.remove', el).onclick = () => removeCard(this);
    $('.save-project', el).onclick = () => this.saveProject();
    $('.name', el).oninput = () => { this.markDirty(); this.update(); };

    $('.copy-set', el).onclick = () => this.copySettings();
    $('.paste-set', el).onclick = () => this.pasteSettings();

    // Replace frames: other pictures, same settings.
    const swap = $('.swap', el); const swapMenu = $('.swap-menu', el);
    const closeSwap = () => { swapMenu.hidden = true; swap.setAttribute('aria-expanded', 'false'); };
    swap.onclick = (e) => { e.stopPropagation(); swapMenu.hidden = !swapMenu.hidden; swap.setAttribute('aria-expanded', String(!swapMenu.hidden)); if (!swapMenu.hidden) $('button', swapMenu).focus(); };
    swapMenu.onkeydown = (e) => { if (e.key === 'Escape') { closeSwap(); swap.focus(); } };
    document.addEventListener('click', (e) => { if (!e.target.closest('.swap-wrap')) closeSwap(); });
    for (const kind of ['folder', 'files']) {
      const input = $(`.swap-${kind}-input`, el);
      $(`.swap-${kind}`, el).onclick = () => { closeSwap(); input.click(); };
      input.onchange = () => { this.replaceFrames([...input.files]); input.value = ''; };
    }
    $('.undo', el).onclick = () => this.undoFrames();
    $('.sel-start', el).onclick = () => this.setSelecting(!this.selecting);
    $('.sel-all', el).onclick = () => { this.picks = new Set(this.picks.size === this.frames.length ? [] : this.frames); this.applySelection(); };
    $('.sel-del', el).onclick = () => this.removeFrames([...this.picks]);

    const drop = $('.drop', el);
    const fileInput = $('.file-input', el);
    const folderInput = $('.folder-input', el);
    $('.pick-files', el).onclick = (e) => { e.stopPropagation(); fileInput.click(); };
    $('.pick-folder', el).onclick = (e) => { e.stopPropagation(); folderInput.click(); };
    // hidden inputs live inside the drop zone; their programmatic clicks bubble here and must not open a second picker
    drop.onclick = (e) => { if (!e.target.closest('input, button')) fileInput.click(); };
    drop.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); } };
    fileInput.onchange = () => { this.addFiles([...fileInput.files]); fileInput.value = ''; };
    folderInput.onchange = () => {
      const files = [...folderInput.files].filter((f) => IMG_EXT.test(f.name)).sort((a, b) => collator.compare(a.name, b.name));
      this.addFiles(files, false); folderInput.value = '';
    };
    // Files can be dropped anywhere on the frames card (the drop box hides once frames are added).
    const zone = $('.frames-block', el);
    zone.ondragover = (e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); zone.classList.add('over'); } };
    zone.ondragleave = (e) => { if (!zone.contains(e.relatedTarget)) zone.classList.remove('over'); };
    zone.ondrop = async (e) => {
      if (!e.dataTransfer.types.includes('Files')) return;
      e.preventDefault(); zone.classList.remove('over');
      const files = await entriesToFiles(e.dataTransfer.items || []);
      files.sort((a, b) => collator.compare(a.webkitRelativePath || a.name, b.webkitRelativePath || b.name));
      this.addFiles(files, false);
    };

    $('.reset-order', el).onclick = () => {
      this.frames.sort((a, b) => a.order - b.order);
      this.framesChanged();
      $('.strip .thumb', el)?.focus?.();
    };
    $('.clear', el).onclick = () => this.removeFrames(this.frames);
    // "Source: @1x" opens the choice of how dense the frames are drawn; "+" shows @4x and free sizes.
    $('.src-badge', el).onclick = (e) => { const m = $('.src-menu', el); m.hidden = !m.hidden; e.currentTarget.setAttribute('aria-expanded', String(!m.hidden)); };
    $('.add-scale', el).onclick = (e) => {
      const box = $('.more-sizes', el); box.hidden = !box.hidden; this.moreSizes = !box.hidden;
      e.currentTarget.setAttribute('aria-expanded', String(!box.hidden)); this.applySizeChips();
      if (!box.hidden) $('.size-add-input', el).focus();
    };
    // A custom scale typed here becomes a chip in the Export scales row (click the chip to take it off).
    const sizeIn = $('.size-add-input', el);
    const addCustom = () => {
      let txt = sizeIn.value.trim(); if (!txt) { this.sizeProblem(''); return; }
      if (/^\d+$/.test(txt) && this.sizeUnit !== 'x') txt = this.sizeUnit + txt; // Width or Height is picked: a bare number is pixels
      const add = parseSizes(txt); const want = this.wantedSize();
      if (!add.length) { this.sizeProblem(this.sizeUnit === 'x' ? 'Use a scale like 0.5 or 40%, or pick Width or Height for pixels.' : `Use whole pixels from 1 to ${MAX_SIDE}, e.g. 90.`); return; }
      if (add.some((t) => want && sizeFactor(t, want) > 4)) { this.sizeProblem('That is more than 4 times your frames. Pick a smaller size.'); return; }
      const f = $('.settings', el); const have = parseSizes(f.sizes.value);
      for (const t of add) if (t !== '1' && !have.includes(t)) have.push(t);
      f.sizes.value = have.join(',');
      sizeIn.value = ''; this.sizeProblem('');
      this.readForm(f.sizes);
    };
    this.sizeUnit = 'x';
    $$('[data-size-unit]', el).forEach((b) => { b.onclick = () => {
      this.sizeUnit = b.dataset.sizeUnit; this.sizeProblem('');
      $$('[data-size-unit]', el).forEach((o) => o.setAttribute('aria-pressed', String(o === b)));
      sizeIn.placeholder = { x: 'e.g. 0.5 or 40%', w: 'Width in px, e.g. 90', h: 'Height in px, e.g. 200' }[this.sizeUnit];
      sizeIn.setAttribute('aria-label', { x: 'Custom scale', w: 'Width in pixels', h: 'Height in pixels' }[this.sizeUnit]); sizeIn.focus();
    }; });
    sizeIn.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); addCustom(); } };
    sizeIn.oninput = () => this.sizeProblem('');
    sizeIn.onchange = addCustom;
    $('.size-add-btn', el).onclick = addCustom;
    $('.chips[aria-label="Export scales"]', el).addEventListener('click', (e) => {
      const c = e.target.closest('[data-custom]'); if (!c) return;
      const f = $('.settings', el);
      f.sizes.value = parseSizes(f.sizes.value).filter((t) => t !== c.dataset.custom).join(',');
      this.readForm(f.sizes);
    });
    // File size optimizer: the three words under the slider are buttons too.
    $$('[data-effort]', el).forEach((b) => { b.onclick = () => { const f = $('.settings', el); f.effort.value = b.dataset.effort; this.readForm(f.effort); }; });
    $('.cancel-job', el).onclick = () => this.cancel();
    // Formats: chosen ones show as filled chips (click to remove); "+ Add format" lists the rest.
    const fmtMenu = $('.fmt-menu', el); const addFmt = $('.add-format', el);
    const closeFmt = () => { fmtMenu.hidden = true; addFmt.setAttribute('aria-expanded', 'false'); };
    addFmt.onclick = (e) => {
      e.stopPropagation();
      if (!fmtMenu.hidden) { closeFmt(); return; }
      const off = $$('input[name=fmt]', el).filter((c) => !c.checked);
      fmtMenu.innerHTML = off.map((c) => `<button type="button" role="menuitem" data-add-fmt="${c.value}">${FMT_LABEL[c.value]}</button>`).join('');
      fmtMenu.hidden = false; addFmt.setAttribute('aria-expanded', 'true'); fmtMenu.querySelector('button')?.focus();
    };
    fmtMenu.onclick = (e) => {
      const b = e.target.closest('[data-add-fmt]'); if (!b) return;
      const c = $(`input[name=fmt][value="${b.dataset.addFmt}"]`, el); c.checked = true; c.dispatchEvent(new Event('change', { bubbles: true }));
      closeFmt(); addFmt.focus();
    };
    fmtMenu.onkeydown = (e) => { if (e.key === 'Escape') { closeFmt(); addFmt.focus(); } };
    document.addEventListener('click', (e) => { if (!e.target.closest('.add-format-wrap')) closeFmt(); });
    // The preview's FPS field and Playback FPS are one setting.
    const pvFps = $('.pv-fps', el);
    pvFps.oninput = () => { const v = Number(pvFps.value); if (!(v > 0)) return; const f = $('.settings', el); f.fps.value = pvFps.value; this.readForm(f.fps); };
    pvFps.onchange = () => this.syncPlayerControls();
    pvFps.onkeydown = (e) => { if (e.key === 'Enter') pvFps.blur(); };
    // Playback: common frame rates are one tap; Loop is Forever, Once or a number of times.
    $$('[data-fps]', el).forEach((b) => { b.onclick = () => { const f = $('.settings', el); f.fps.value = b.dataset.fps; this.readForm(f.fps); }; });
    $$('[data-loop]', el).forEach((b) => { b.onclick = () => {
      const f = $('.settings', el); const mode = b.dataset.loop;
      this.loopTimes = mode === 'count';
      this.settings.loop_count = mode === 'forever' ? 0 : mode === 'once' ? 1 : Math.max(2, this.lastRepeat || 2);
      this.applyLoop(); this.readForm(f.loop_count);
      if (this.loopTimes) { f.loop_count.focus(); f.loop_count.select(); }
    }; });
    $$('.seg-btn[data-fview]', el).forEach((b) => { b.onclick = () => { this.settings.frames_view = b.dataset.fview; saveSettings(this.settings); this.applyThumb(); }; });
    $('.link', el).onclick = () => {
      this.settings.lock_aspect = !this.settings.lock_aspect; saveSettings(this.settings);
      this.applyLock(); if (this.settings.lock_aspect) this.syncAspect('width');
    };
    // Density: "Your frames are @3x" + export chips. The main size can be off too, as long as another one is on.
    $$('[data-base]', el).forEach((btn) => {
      btn.onclick = () => {
        const st = this.settings; st.base_density = Number(btn.dataset.base);
        st.densities = (st.densities || []).filter((d) => d !== st.base_density);
        this.readForm({ name: 'base' }); this.draw(); this.applyPlace();
        $('.src-menu', el).hidden = true; $('.src-badge', el).setAttribute('aria-expanded', 'false');
      };
    });
    $$('[data-density]', el).forEach((c) => {
      c.onclick = () => {
        const st = this.settings; const d = Number(c.dataset.density);
        if (d === (st.base_density || 1)) {
          if (!st.skip_main && !this.hasExtraSizes()) { this.sizeNote = 'Keep at least one size on. Pick another one first.'; this.sizeCaption(); return; }
          st.skip_main = !st.skip_main; this.readForm({ name: 'density' }); return;
        }
        const set = new Set(st.densities || []);
        if (set.has(d)) set.delete(d); else set.add(d);
        st.densities = [...set].sort((x, y) => y - x);
        this.readForm({ name: 'density' });
      };
    });
    $('.clear-results', el).onclick = () => this.clearResults();
    // One zip with every file this card made.
    $('.download-all', el).onclick = () => {
      if (!this.job) return;
      const a = document.createElement('a');
      a.href = withToken(`/api/jobs/${this.job}/zip`); a.download = `${this.name}.zip`;
      document.body.append(a); a.click(); a.remove();
    };

    // strip: per-frame ops + desktop drag reorder (event delegation)
    const strip = $('.strip', el);
    const replaceInput = $('.replace-input', el);
    strip.onclick = (e) => {
      if (e.target.closest('.add-tile')) { fileInput.click(); return; }
      const thumb = e.target.closest('.thumb'); if (!thumb) return;
      const i = Number(thumb.dataset.i);
      const btn = e.target.closest('button[data-op]');
      // Ctrl/⌘-click or Shift-click starts a selection, as in a file manager.
      if (!btn && !this.selecting && (e.ctrlKey || e.metaKey || e.shiftKey)) {
        this.setSelecting(true);
        if (e.shiftKey && this.picked) this.pickFrame(this.player.i);
      }
      if (this.selecting) { this.pickFrame(i, e.shiftKey); return; }
      if (!btn) { this.showFrame(i); return; }
      const op = btn.dataset.op;
      if (op === 'menu') {
        const open = thumb.classList.contains('open');
        $$('.thumb.open', strip).forEach((t) => { t.classList.remove('open'); $('.kebab', t)?.setAttribute('aria-expanded', 'false'); });
        thumb.classList.toggle('open', !open); btn.setAttribute('aria-expanded', String(!open));
        // The menu opens to the left of the ⋮; on a tile near the left edge, open it to the right instead.
        const menu = $('.ops', thumb); menu.classList.remove('to-right');
        if (!open && menu.getBoundingClientRect().left < strip.getBoundingClientRect().left) menu.classList.add('to-right');
        return;
      }
      thumb.classList.remove('open');
      if (op === 'show') { this.showFrame(i); return; }
      if (op === 'replace') { replaceInput.dataset.i = i; replaceInput.click(); return; }
      if (op === 'del') this.removeFrames([this.frames[i]]);
    };
    document.addEventListener('click', (e) => { if (!e.target.closest('.thumb.open')) $$('.thumb.open', strip).forEach((t) => t.classList.remove('open')); });
    strip.onkeydown = (e) => {
      if (this.selecting) {
        const t = e.target.closest('.thumb'); const k = e.key;
        if (k === 'Escape') { this.setSelecting(false); $('.sel-start', el).focus(); }
        else if ((k === ' ' || k === 'Enter') && t) this.pickFrame(Number(t.dataset.i), e.shiftKey);
        else if ((k === 'Delete' || k === 'Backspace') && this.picks.size) this.removeFrames([...this.picks]);
        else if (k.toLowerCase() === 'a' && (e.ctrlKey || e.metaKey)) { this.picks = new Set(this.frames); this.applySelection(); }
        else return;
        e.preventDefault(); return;
      }
      if (e.key === 'Escape') $$('.thumb.open', strip).forEach((t) => { t.classList.remove('open'); $('.kebab', t)?.focus(); });
    };
    replaceInput.onchange = () => {
      const f = replaceInput.files[0]; const i = Number(replaceInput.dataset.i);
      if (f && this.frames[i]) { URL.revokeObjectURL(this.frames[i].url); this.frames[i] = { file: f, url: URL.createObjectURL(f), order: this.frames[i].order }; this.framesChanged(); }
      replaceInput.value = '';
    };
    let dragFrom = -1;
    strip.ondragstart = (e) => { const t = e.target.closest('.thumb'); if (!t) return; dragFrom = Number(t.dataset.i); t.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(dragFrom)); };
    strip.ondragend = () => { $$('.thumb', strip).forEach((t) => t.classList.remove('dragging', 'drop-target')); dragFrom = -1; };
    strip.ondragover = (e) => { if (dragFrom < 0) return; e.preventDefault(); $$('.thumb', strip).forEach((t) => t.classList.remove('drop-target')); e.target.closest('.thumb')?.classList.add('drop-target'); };
    strip.ondrop = (e) => {
      if (dragFrom < 0) return; e.preventDefault();
      const t = e.target.closest('.thumb'); if (!t) return;
      const to = Number(t.dataset.i);
      if (to === dragFrom) return;
      // Every frame away from its import place gets a mark like "3→4" (see origPlaces), so a swap shows on both frames.
      const [m] = this.frames.splice(dragFrom, 1); this.frames.splice(to, 0, m);
      this.framesChanged();
    };

    // player
    this.wirePlace();
    $('.play', el).onclick = () => this.togglePlay();
    const sf = $('.settings', el);
    $('.pv-loop', el).onclick = () => {
      const forever = !this.settings.loop_count;
      this.settings.loop_count = forever ? Math.max(1, this.lastRepeat || 1) : 0;
      this.applyLoop(); this.readForm(sf.loop_count);
      if (forever) sf.loop_count.select();
    };
    $('.scrub', el).oninput = (e) => {
      const v = Number(e.target.value);
      if (this.view.mode === 'lottie') { this.dotLottie?.pause(); this.setPlaying(false); this.dotLottie?.setFrame(v); this.counter(v, Number(e.target.max) + 1); return; }
      this.player.playing && this.togglePlay(false); this.player.i = v; this.picked = true; this.draw();
    };
    $('.zoom-in', el).onclick = () => this.stepZoom(1);
    $('.zoom-out', el).onclick = () => this.stepZoom(-1);
    $('.zoom-fit', el).onclick = () => { this.zoom = 'fit'; this.applyZoom(); };
    // Preview background: white, black, checkerboard or any colour (remembered with the card's settings).
    $$('[data-bgset]', el).forEach((btn) => { btn.onclick = () => { this.settings.preview_bg = btn.dataset.bgset; saveSettings(this.settings); this.applyBg(); }; });
    $('.bg-color', el).oninput = (e) => { this.settings.preview_bg = 'custom'; this.settings.preview_color = e.target.value; saveSettings(this.settings); this.applyBg(); };
    $('.bg-color', el).onclick = () => { if (this.settings.preview_bg !== 'custom') { this.settings.preview_bg = 'custom'; saveSettings(this.settings); this.applyBg(); } };

    // settings
    const form = $('.settings', el);
    form.addEventListener('input', (e) => this.readForm(e.target));
    form.addEventListener('change', (e) => this.readForm(e.target));
    form.onsubmit = (e) => { e.preventDefault(); this.generate(); };
  }

  writeForm() {
    const s = this.settings; const f = $('.settings', this.el);
    f.preset.value = s.preset in PRESETS ? s.preset : 'custom';
    $$('input[name=fmt]', f).forEach((c) => { c.checked = s.formats.includes(c.value); });
    for (const k of ['quality', 'fps', 'effort', 'width', 'height', 'fit', 'target_kb', 'max_colors', 'lottie_image', 'lottie_detail', 'background', 'sizes']) {
      if (f[k]) f[k].value = s[k] ?? '';
    }
    this.applyLoop();
    f.scale_unit.value = s.scale_unit === 'x' ? 'x' : 'pct';
    f.scale.value = s.scale_pct == null ? '' : s.scale_unit === 'x' ? +(s.scale_pct / 100).toFixed(4) : s.scale_pct;
    f.scale.placeholder = s.scale_unit === 'x' ? '1' : '100';
    for (const k of ['delta', 'dedupe', 'reverse', 'pingpong', 'flatten']) f[k].checked = !!s[k];
    f.smooth.checked = s.dither !== 'none';
    f.limit_size.checked = !!s.target_kb; f.target_kb.disabled = !s.target_kb;
    this.applyLock(); this.applyThumb(); this.applyBg();
    this.caption();
  }

  readForm(target) {
    if (target) this.markDirty();
    const f = $('.settings', this.el); const s = this.settings;
    const num = (v) => (v === '' || v == null ? null : Number(v));
    if (target?.name === 'preset' && f.preset.value in PRESETS) {
      Object.assign(s, PRESETS[f.preset.value]);
      s.preset = f.preset.value;
      this.writeForm();
    } else if (target?.name && !NON_PRESET.includes(target.name)) {
      s.preset = 'custom';
      f.preset.value = 'custom';
    }
    s.formats = $$('input[name=fmt]:checked', f).map((c) => c.value);
    if (f.quality.value === '0') f.quality.value = '1';
    s.quality = num(f.quality.value); s.fps = num(f.fps.value) || 24; if (target?.name === 'fps') this.syncPlayerControls(); if (target?.name === 'loop_count') $('.times-unit', this.el).textContent = Number(f.loop_count.value) === 1 ? 'time' : 'times'; if (!f.loop_count.hidden) s.loop_count = Math.max(1, num(f.loop_count.value) || 1);
    if (target?.name === 'loop_count' && document.activeElement === f.loop_count) this.syncPlayerControls();
    if (target?.name === 'scale_unit') {
      // keep the same scale, just show it in the other unit
      s.scale_unit = f.scale_unit.value; this.writeForm();
    }
    // Width/height and scale are alternatives: typing one clears the other so the caption never lies.
    if (target?.name === 'scale' && f.scale.value) { f.width.value = ''; f.height.value = ''; }
    if ((target?.name === 'width' || target?.name === 'height') && target.value) f.scale.value = '';
    if (s.lock_aspect && (target?.name === 'width' || target?.name === 'height')) this.syncAspect(target.name);
    s.effort = num(f.effort.value); s.width = num(f.width.value); s.height = num(f.height.value);
    const sc = num(f.scale.value);
    s.scale_unit = f.scale_unit.value; s.scale_pct = sc == null ? null : s.scale_unit === 'x' ? sc * 100 : sc;
    s.sizes = f.sizes.value;
    if (target?.name === 'limit_size') {
      f.target_kb.disabled = !f.limit_size.checked;
      if (f.limit_size.checked) f.target_kb.focus(); else f.target_kb.value = '';
    }
    s.fit = f.fit.value; s.target_kb = f.limit_size.checked ? num(f.target_kb.value) : null; s.max_colors = num(f.max_colors.value);
    s.dither = f.smooth.checked ? 'ordered' : 'none';
    s.lottie_image = f.lottie_image.value; s.lottie_detail = Number(f.lottie_detail.value) || 0; s.background = f.background.value;
    for (const k of ['delta', 'dedupe', 'reverse', 'pingpong', 'flatten']) s[k] = f[k].checked;
    this.caption();
    this.estimateState();
    if (['flatten', 'background', 'width', 'height', 'fit', 'scale'].includes(target?.name)) { this.draw(); this.applyPlace(); }
    saveSettings(s);
    if (this.status === 'done') this.status = 'ready'; // results are now stale
    this.update();
    updateGlobal();
  }

  caption() {
    const q = this.settings.quality; const f = $('.settings', this.el);
    const name = { 'mobile-tiny': 'Tiny', balanced: 'Balanced', high: 'High', lossless: 'Lossless' }[this.settings.preset] || 'Custom';
    const slider = $('.q-slider', f);
    slider.style.setProperty('--q', q);
    // live preview: 1% very blurry, 50% a little soft, 100% sharp. blur = 6px * t^1.6, t = distance from 100% (0..1)
    const t = Math.min(1, Math.max(0, (100 - q) / 99));
    $('.q-preview svg', f)?.style.setProperty('--qblur', `${(6 * t ** 1.6).toFixed(2)}px`);
    slider.dataset.edge = q <= 12 ? 'start' : q >= 90 ? 'end' : '';
    f.qout.value = `${q}% (${name})`;
    const e = Number(this.settings.effort) || 2; 
    const et = $('.e-tiles', f); if (et) et.dataset.e = String(e);
    $$('[data-effort]', f).forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.effort) === e)));
    $('.e-caption', f).textContent = `${['Large file, fastest to make', 'Medium file, moderate time: a good balance', 'Small file, slowest to make'][e - 1]}. The picture looks the same either way.`;
    $('.caption', f).textContent =
      q >= 100 ? 'Lossless: pixel-exact, biggest files.'
      : q >= 90 ? 'Near-lossless: differences are very hard to see.'
      : q >= 75 ? 'Balanced: small files, minor colour banding on gradients.'
      : q >= 50 ? 'Small: visible banding on smooth gradients and shadows.'
      : 'Tiny: strong colour reduction, best for flat art.';
    this.sizeCaption();
  }

  /** Natural size of the first frame, once it has loaded. */
  srcSize() { const im = this.sourceImgs[0]; return im ? [im.naturalWidth, im.naturalHeight] : null; }

  /** Main output size as the server computes it (width/height win over scale). */
  /** True when the size asked for is over the limit, so the output is smaller than the frames. */
  sizeCapped() {
    const src = this.srcSize(); const s = this.settings; if (!src) return false;
    const k = s.width ? s.width / src[0] : s.height ? s.height / src[1] : (s.scale_pct || 100) / 100;
    return s.width && s.height ? Math.max(s.width, s.height) > MAX_SIDE : Math.max(src[0], src[1]) * k > MAX_SIDE;
  }

  /** The size asked for, before the size limit; the @1x frame and the export scales are taken from it. */
  wantedSize() {
    const src = this.srcSize(); const s = this.settings;
    if (!src) return null;
    const [sw, sh] = src; let w; let h;
    if (s.width && s.height) [w, h] = [s.width, s.height];
    else if (s.width) [w, h] = [s.width, Math.round(s.width * sh / sw)];
    else if (s.height) [w, h] = [Math.round(s.height * sw / sh), s.height];
    else { const k = (s.scale_pct || 100) / 100; [w, h] = [Math.round(sw * k), Math.round(sh * k)]; }
    return [w, h];
  }

  outSize() { const w = this.wantedSize(); return w && limitSize(...w); }

  /** Every extra size as a multiplier of the main size: density chips first, then custom scales and pixel sizes. */
  extraFactors() {
    const st = this.settings; const base = st.base_density || 1; const want = this.wantedSize();
    return [...(st.densities || []).filter((d) => d !== base).map((d) => d / base), ...parseSizes(st.sizes).map((t) => sizeFactor(t, want))].filter(Boolean);
  }

  hasExtraSizes() { const st = this.settings; return (st.densities || []).some((d) => d !== (st.base_density || 1)) || parseSizes(st.sizes).length > 0; }

  /** The main size is left out: its chip is off, and no other size comes to the same thing. */
  skipsMain() { return !!this.settings.skip_main && this.hasExtraSizes() && !this.extraFactors().some((k) => Math.abs(k - 1) <= 1e-4); }

  /** The sizes the export makes: [{ w, h, k }], k = multiplier of the main size. Same-size repeats are made once. */
  /** How many times more pixels each way the pictures inside a Lottie hold. Same rules as lottie_picture_size() in the engine. */
  lottieDetail(w, h) {
    const s = this.settings; const long = Math.max(w, h); const of = s.fit === 'cover' ? Math.min : Math.max;
    const want = s.lottie_detail >= 1 ? s.lottie_detail : Math.min(s.quality >= 100 ? 4 : 3, 1024 / long);
    const source = this.sourceImgs.filter(Boolean).map((im) => (/\.svg$/i.test(im.file?.name || '') ? 8 : of(im.naturalWidth / w, im.naturalHeight / h) / this.place.scale));
    return Math.max(1, Math.min(want, Math.max(1, ...source), 4096 / long));
  }

  lottieCaption() {
    const o = this.exportSizes()[0]; const el = $('.lottie-cap', this.el);
    // The line always keeps its place: appearing late, it pushed the buttons below away from under a click.
    if (!o) { if (!this.frames.length || !el.textContent) el.textContent = 'Add frames to see the picture size.'; return; }
    const k = this.lottieDetail(o.w, o.h); const size = `${Math.round(o.w * k)} × ${Math.round(o.h * k)} px`;
    // short enough for one line on desktop and two on a phone, in any font: see .lottie-cap
    el.textContent = k > 1.01 ? `Stored at ${size} (${+k.toFixed(1)}×): sharper, bigger file.`
      : `Stored at the export size, ${size}: soft if enlarged.`;
  }

  exportSizes() {
    const want = this.wantedSize(); if (!want) return [];
    const named = !!this.buildSettings().base_density; const out = [];
    for (const k of [...(this.skipsMain() ? [] : [1]), ...this.extraFactors().filter((x) => Math.abs(x - 1) > 1e-4)]) {
      const [w, h] = limitSize(Math.round(want[0] * k), Math.round(want[1] * k));
      if (named || !out.some((o) => o.w === w && o.h === h)) out.push({ w, h, k });
    }
    return out;
  }

  sizeProblem(text) {
    const i = $('.size-add-input', this.el); if (text) i.setAttribute('aria-invalid', 'true'); else i.removeAttribute('aria-invalid');
    this.sizeNote = text; this.sizeCaption();
  }

  applySizeChips() {
    const st = this.settings; const base = st.base_density || 1;
    if (st.skip_main && !this.hasExtraSizes()) st.skip_main = false; // the last other size went away
    $$('[data-base]', this.el).forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.base) === base)));
    $$('[data-density]', this.el).forEach((c) => {
      const d = Number(c.dataset.density); const main = d === base;
      c.setAttribute('aria-pressed', String(main ? !st.skip_main : (st.densities || []).includes(d)));
      c.classList.toggle('main', main);
      c.title = main ? 'The size of your frames' : d > base ? 'Bigger than your frames (upscaled, may look soft)' : '';
    });
    $('.src-badge b', this.el).textContent = `@${base}x`;
    $('[data-density="4"]', this.el).hidden = !(this.moreSizes || base === 4 || (st.densities || []).includes(4));
    // custom scales show as chips, on, before the "+" button
    const row = $('.chips[aria-label="Export scales"]', this.el);
    $$('.chip.custom', row).forEach((c) => c.remove());
    const plus = $('.add-scale', row);
    for (const v of parseSizes(st.sizes)) {
      const label = sizeLabel(v);
      plus.insertAdjacentHTML('beforebegin', `<button type="button" class="chip toggle custom" data-custom="${v}" aria-pressed="true" aria-label="Custom size ${label}, click to take it off" title="Custom size: click to take it off"><span>${label}</span></button>`);
    }
  }

  sizeCaption() {
    this.applySizeChips();
    const el = $('.size-caption', this.el); const list = this.exportSizes(); const f = $('.settings', this.el);
    const bad = this.settings.sizes && !parseSizes(this.settings.sizes).length;
    f.sizes.setAttribute('aria-invalid', String(!!bad));
    const note = this.sizeNote; this.sizeNote = '';
    el.classList.toggle('err', !!note);
    if (note) { el.textContent = note; return; }
    if (!list.length) { el.textContent = this.hasExtraSizes() ? 'Add frames to see the pixel sizes.' : ''; return; }
    const base = this.buildSettings().base_density;
    el.textContent = `Output resolution: ${list.map(({ w, h, k }) => `${base ? `@${+(base * k).toFixed(2)}x ` : ''}${w} × ${h}`).join(' · ')} px${this.sizeCapped() ? `. Shrunk to fit the ${MAX_SIDE} px limit.` : ''}`;
  }

  /** With the link on, typing one side fills the other from the source (or current) aspect ratio. */
  syncAspect(changed) {
    const f = $('.settings', this.el);
    const src = this.srcSize();
    const w = Number(f.width.value) || null; const h = Number(f.height.value) || null;
    const ratio = src ? src[0] / src[1] : (this.settings.width && this.settings.height ? this.settings.width / this.settings.height : null);
    if (!ratio) return;
    if (changed === 'width') f.height.value = w ? Math.max(1, Math.round(w / ratio)) : '';
    else f.width.value = h ? Math.max(1, Math.round(h * ratio)) : '';
    this.settings.width = Number(f.width.value) || null; this.settings.height = Number(f.height.value) || null;
  }

  applyLock() {
    const b = $('.link', this.el); const on = !!this.settings.lock_aspect;
    b.setAttribute('aria-pressed', String(on));
    b.title = on ? 'Aspect ratio locked: click to set width and height separately' : 'Aspect ratio unlocked: click to lock';
  }

  /** Repeat: "Forever" (loop_count 0) or a number of plays, so the UI never shows a bare 0 meaning forever. */
  applyLoop() {
    const f = $('.settings', this.el); const n = this.settings.loop_count || 0;
    const mode = !n ? 'forever' : this.loopTimes || n > 1 ? 'count' : 'once';
    $$('[data-loop]', this.el).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.loop === mode)));
    f.loop_count.hidden = mode !== 'count'; $('.pb-times', this.el).hidden = mode !== 'count';
    if (n) f.loop_count.value = n;
    $('.times-unit', this.el).textContent = n === 1 ? 'time' : 'times';
    this.syncPlayerControls();
  }

  /** "8 frames · 1 s per loop": what the frame rate means for this animation. */
  playSummary() {
    const s = this.settings; const c = this.frames.length; const n = s.pingpong && c > 2 ? 2 * c - 2 : c; const el = $('.pb-sum', this.el);
    $$('[data-fps]', this.el).forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.fps) === Number(s.fps))));
    // one file can hold a whole animation (GIF, WebP, APNG), and its length is only known after the export
    el.hidden = c < 2 || this.frames.some((f) => /gif/i.test(f.file.type)); if (el.hidden) return;
    const sec = n / (Number(s.fps) || 24); const t = (x) => (x >= 60 ? `${Math.floor(x / 60)} min ${Math.round(x % 60)} s` : `${+x.toFixed(x < 10 ? 2 : 1)} s`);
    const k = s.loop_count || 0;
    el.textContent = `${n} frames · ${t(sec)}${k === 1 ? ', then stops' : k ? ` × ${k} = ${t(sec * k)}, then stops` : ' per loop'}`;
  }

  syncPlayerControls() {
    this.playSummary();
    const s = this.settings; const el = this.el; const n = s.loop_count || 0; const forever = !n;
    if (n) this.lastRepeat = n;
    const pv = $('.pv-fps', el); if (document.activeElement !== pv) pv.value = +(Number(s.fps) || 24).toFixed(2);
    const b = $('.pv-loop', el);
    b.setAttribute('aria-pressed', String(forever));
    b.title = forever ? 'Loops forever: click to stop looping' : `Plays ${n}×: click to loop forever`;
    b.setAttribute('aria-label', forever ? 'Loop forever' : `Loop off, plays ${n} times`);
  }

  applyBg() {
    const s = this.settings; const bg = s.preview_bg || 'checker'; const color = s.preview_color || '#ff6a3d';
    const stage = $('.stage', this.el);
    stage.dataset.bg = bg; stage.style.setProperty('--stage-color', color);
    $$('[data-bgset]', this.el).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.bgset === bg)));
    const custom = $('.bg-custom', this.el); custom.setAttribute('aria-pressed', String(bg === 'custom'));
    custom.style.setProperty('--swatch', color); $('.bg-color', this.el).value = color;
  }

  applyThumb() {
    const v = this.settings.frames_view === 'list' ? 'list' : 'grid';
    $('.strip', this.el).dataset.view = v;
    $$('.seg-btn[data-fview]', this.el).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.fview === v)));
  }

  /** Show one source frame in the preview, paused. */
  showFrame(i) {
    this.player.i = i; this.picked = true; if (this.view.tab !== 'source') this.showTab('source');
    this.togglePlay(false); this.draw();
    if (!matchMedia('(min-width: 960px)').matches) $('.preview-block', this.el)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  addFiles(files, sort = true, undoable = false) {
    const ok = files.filter((f) => f && (IMG_EXT.test(f.name) || f.type.startsWith('image/')));
    if (sort) ok.sort((a, b) => collator.compare(a.name, b.name));
    for (const file of ok) this.frames.push({ file, url: URL.createObjectURL(file), order: ++this.imported });
    // The card is named after its first frames, until someone types a name.
    if (this.frames.length && (this.name.startsWith('animation-') || this.renaming) && ok[0]) {
      const base = (ok[0].webkitRelativePath?.split('/')[0] || ok[0].name.replace(/[_-]?\d*\.[^.]+$/, ''))
        .replace(/[^\w-]+/g, '_').replace(/_{2,}/g, '_').replace(/^[_-]+|[_-]+$/g, '');
      if (base) { $('.name', this.el).value = base.slice(0, 64); this.autoName = this.name; }
    }
    this.framesChanged(undoable);
  }

  /** Other pictures in this card. Every setting stays; a name taken from the old frames follows the new ones. */
  replaceFrames(files) {
    const ok = files.filter((f) => IMG_EXT.test(f.name) || f.type.startsWith('image/'));
    if (!ok.length) { if (files.length) this.showError('No pictures found there. Your frames are unchanged.'); return; }
    ok.sort((a, b) => collator.compare(a.webkitRelativePath || a.name, b.webkitRelativePath || b.name));
    this.keepUndo(`Replaced ${this.frames.length} frame${this.frames.length === 1 ? '' : 's'} with ${ok.length}. Settings kept.`);
    this.frames = []; this.imported = 0;
    this.projectId = null; // Save makes a new project, so the one with the old frames is not overwritten
    this.renaming = this.name === this.autoName;
    this.addFiles(ok, false, true); this.renaming = false;
  }

  removeFrames(list) {
    const gone = new Set(list); if (!gone.size) return;
    this.keepUndo(gone.size === this.frames.length ? 'All frames removed.' : `${gone.size} frame${gone.size === 1 ? '' : 's'} deleted.`);
    this.frames = this.frames.filter((f) => !gone.has(f));
    this.selecting = false;
    this.framesChanged(true);
  }

  /** Remember the frames before a delete or replace. One step back, until the frames change again. */
  keepUndo(text) {
    this.dropUndo();
    this.undo = { text, frames: [...this.frames], imported: this.imported, projectId: this.projectId, name: this.name, autoName: this.autoName };
  }

  dropUndo() {
    const now = new Set(this.frames);
    this.undo?.frames.forEach((f) => { if (!now.has(f)) URL.revokeObjectURL(f.url); });
    this.undo = null;
  }

  undoFrames() {
    const u = this.undo; if (!u) return;
    const back = new Set(u.frames); this.frames.forEach((f) => { if (!back.has(f)) URL.revokeObjectURL(f.url); });
    if (this.name === this.autoName) $('.name', this.el).value = u.name;
    Object.assign(this, { undo: null, frames: u.frames, imported: u.imported, projectId: u.projectId, autoName: u.autoName });
    this.framesChanged();
  }

  setSelecting(on) { this.selecting = on; this.picks = new Set(); this.lastPick = -1; this.applySelection(); }

  /** Select or unselect frame i; with `range`, everything from the last one picked. */
  pickFrame(i, range = false) {
    const f = this.frames[i]; if (!f) return;
    if (range && this.lastPick >= 0) this.frames.slice(Math.min(i, this.lastPick), Math.max(i, this.lastPick) + 1).forEach((x) => this.picks.add(x));
    else if (!this.picks.delete(f)) this.picks.add(f);
    this.lastPick = i; this.applySelection();
  }

  applySelection() {
    const on = !!this.selecting && this.frames.length > 0; this.selecting = on;
    const strip = $('.strip', this.el); const desktop = matchMedia('(pointer: fine)').matches;
    this.picks = new Set(on ? this.frames.filter((f) => this.picks?.has(f)) : []);
    const k = this.picks.size; const n = this.frames.length;
    strip.classList.toggle('selecting', on);
    if (on) strip.setAttribute('role', 'group'); else strip.removeAttribute('role');
    $$('.thumb', strip).forEach((t, i) => {
      const sel = this.picks.has(this.frames[i]);
      t.classList.toggle('selected', sel); t.draggable = desktop && !on; if (on) t.classList.remove('open');
      if (on) { t.tabIndex = 0; t.setAttribute('role', 'checkbox'); t.setAttribute('aria-checked', String(sel)); t.setAttribute('aria-label', `Frame ${i + 1}, ${this.frames[i].file.name}`); }
      else for (const a of ['tabindex', 'role', 'aria-checked', 'aria-label']) t.removeAttribute(a);
    });
    const start = $('.sel-start', this.el); start.setAttribute('aria-pressed', String(on)); $('span', start).textContent = on ? 'Done' : 'Select';
    $('.sel-bar', this.el).hidden = !on; $('.strip-actions', this.el).hidden = on;
    $('.sel-count', this.el).textContent = k ? `${k} of ${n} selected` : `${desktop ? 'Click' : 'Tap'} the frames to select`;
    $('.sel-all span', this.el).textContent = k === n && n ? 'Select none' : 'Select all';
    const del = $('.sel-del', this.el); del.disabled = !k; $('span', del).textContent = k ? `Delete ${k}` : 'Delete';
  }

  framesChanged(undoable = false) {
    if (!undoable) this.dropUndo();
    const bar = $('.undo-bar', this.el); bar.hidden = !this.undo; $('span', bar).textContent = this.undo?.text || '';
    this.markDirty();
    // The old files no longer match these frames: delete them on the server now rather than in an hour.
    if (this.job) api(`/api/jobs/${this.job}`, { method: 'DELETE' }).catch(() => {});
    this.report = null; this.job = null; this.expiresAt = 0;
    // Move, scale & rotate stays for the next frames, like every other setting.
    if (!this.frames.length) this.setPlacing(false);
    if (this.status !== 'running' && this.status !== 'queued') this.status = this.frames.length ? 'ready' : 'empty';
    this.renderStrip();
    this.loadPlayer();
    this.renderResults();
    this.update();
    updateGlobal();
    this.estimateState();
  }

  /* --- size estimate, only when asked: a quick, rough one made in this browser by estimate.js --- */
  /** What an estimate depends on, so numbers on screen can be marked as old once something changes. */
  estimateKey() {
    const { name, ...rest } = this.buildSettings();
    return JSON.stringify([rest, this.frames.map((f) => [f.file.name, f.file.size, f.file.lastModified])]);
  }

  /** Show the right state of the estimate box. Never starts one: that is the button's job. */
  estimateState() {
    const box = $('.est', this.el); const btn = $('.est-btn', box);
    if (!this.frames.length || !this.settings.formats.length) { this.estRun?.worker?.terminate(); this.estRun = null; this.estBusy = false; box.hidden = true; this.estKey = null; $('.est-list', box).innerHTML = ''; $('.est-note', box).textContent = ''; return; }
    box.hidden = false;
    const old = !!this.estKey && this.estKey !== this.estimateKey();
    box.classList.toggle('busy', !!this.estBusy); box.classList.toggle('old', old);
    btn.disabled = !!this.estBusy; $('.est-cancel', box).hidden = !this.estBusy;
    $('span', btn).textContent = this.estBusy ? 'Estimating…' : this.estKey ? 'Estimate again' : 'Estimate sizes';
    $('.est-state', box).textContent = old && !this.estBusy ? 'Outdated' : '';
  }

  async runEstimate() {
    if (this.estBusy) return;
    const run = (this.estRun = { worker: null });
    this.estBusy = true; const key = this.estimateKey(); this.estimateState();
    const ok = await this.estimateOnce(run);
    run.worker?.terminate();
    if (this.estRun !== run) return; // cancelled, and maybe started again
    this.estBusy = false; if (!this.el.isConnected) return;
    this.estKey = ok && this.frames.length ? key : null;
    this.estimateState();
  }

  cancelEstimate() {
    if (!this.estBusy) return;
    this.estRun.worker?.terminate(); this.estRun = null; this.estBusy = false;
    this.estimateState(); $('.est-btn', this.el).focus({ preventScroll: true });
  }

  /** What the worker draws for a frame: the small preview copy when it is sharp enough, else the original. */
  async estimatePic(f, longest) {
    const lite = this.lite.get(f.file);
    if (lite && Math.max(lite.width, lite.height) >= longest) return createImageBitmap(lite);
    if (!/svg/i.test(f.file.type) && !/\.svg$/i.test(f.file.name)) return f.file;
    const im = this.sourceImgs.find((x) => x?.file === f.file); // workers can't read SVG
    const c = document.createElement('canvas'); c.width = im.naturalWidth; c.height = im.naturalHeight; c.getContext('2d').drawImage(im, 0, 0);
    return createImageBitmap(c);
  }

  async estimateOnce(run) {
    const box = $('.est', this.el); const n = this.frames.length; const st = this.buildSettings(); const sizes = this.exportSizes();
    if (!n || !st.formats.length || !sizes.length) return false;
    try {
      // consecutive frames from the middle: what changes between them is what the file has to store
      const k = Math.min(n, ESTIMATE_SAMPLE); const a = Math.floor((n - k) / 2);
      const zoom = Math.max(1, st.place.scale); if (st.formats.some((f) => f === 'lottie' || f === 'dotlottie')) sizes.forEach((o) => { o.detail = this.lottieDetail(o.w, o.h); });
      const longest = Math.max(...sizes.map((o) => Math.max(o.w, o.h) * (o.detail || 1))) * zoom;
      const pics = await Promise.all(this.frames.slice(a, a + k).map((f) => this.estimatePic(f, longest)));
      if (this.estRun !== run) return false;
      const worker = (run.worker = new Worker('estimate.js'));
      const out = await new Promise((res, rej) => {
        worker.onmessage = ({ data }) => (data.error ? rej(new Error(data.error)) : res(data.out));
        worker.onerror = (e) => { e.preventDefault(); rej(new Error('this browser cannot do it')); };
        worker.postMessage({ pics, sizes, settings: { ...st, place: { ...st.place } }, total: st.pingpong && n > 2 ? 2 * n - 2 : n }, pics.filter((p) => p instanceof ImageBitmap));
      });
      if (this.estRun !== run) return false;
      this.renderEstimate(sizes.flatMap((o, i) => st.formats.map((format) => ({ format, width: o.w, height: o.h, size: out[i][format], density: st.base_density ? +(st.base_density * o.k).toFixed(2) : null }))));
      return true;
    } catch (e) {
      if (this.estRun !== run) return false;
      $('.est-list', box).innerHTML = '';
      $('.est-note', box).textContent = `Could not estimate: ${e.message || e}`; return false;
    }
  }

  renderEstimate(outputs) {
    const box = $('.est', this.el); const target = this.settings.target_kb ? this.settings.target_kb * 1024 : null;
    const label = { apng: 'APNG', webp: 'WebP', lottie: 'Lottie JSON', dotlottie: 'dotLottie' };
    const rows = outputs.map((o) => {
      const dens = o.density && `${o.density}x`;
      const capped = target && o.size > target;
      return { name: `${label[o.format] || o.format}${dens ? ` @${dens}` : ''}`, dims: `${o.width}×${o.height}`, size: capped ? target : o.size, capped };
    });
    const max = Math.max(...rows.map((r) => r.size), 1);
    const total = rows.reduce((a, r) => a + r.size, 0);
    $('.est-list', box).innerHTML = rows.map((r) => `
      <li><span class="est-name">${esc(r.name)}</span><span class="est-dims">${r.dims}</span>
        <span class="est-bar" aria-hidden="true"><i style="width:${Math.max(2, (r.size / max) * 100).toFixed(1)}%"></i></span>
        <span class="est-size">${r.capped ? '≤ ' : '~'}${fmtBytes(r.size)}</span></li>`).join('')
      + (rows.length > 1 ? `<li class="est-total"><span class="est-name">Total</span><span class="est-size">~${fmtBytes(total)}</span></li>` : '');
    $('.est-note', box).textContent = `A quick, rough guess. Real files can be quite a bit bigger or smaller.${rows.some((r) => r.capped) ? ' ≤ means the size limit will shrink it.' : ''}`;
  }

  /** Each frame's place in import order among the frames still here (1-based); deleted frames close the gap. */
  origPlaces() {
    const rank = new Map([...this.frames].sort((a, b) => a.order - b.order).map((f, k) => [f, k + 1]));
    return this.frames.map((f) => rank.get(f));
  }

  renderStrip() {
    const strip = $('.strip', this.el);
    const desktop = matchMedia('(pointer: fine)').matches;
    const n = this.frames.length;
    const orig = this.origPlaces();
    $('.reset-order', this.el).hidden = !orig.some((p, i) => p !== i + 1);
    strip.innerHTML = this.frames.map((f, i) => `
      <li class="thumb" data-i="${i}" draggable="${desktop}" title="${esc(f.file.name)}${f.w ? ` · ${f.w}×${f.h}` : ''} · ${fmtBytes(f.file.size)}">
        <span class="tick" aria-hidden="true"></span><span class="pic checker"><img src="${f.url}" alt="Frame ${i + 1}" loading="lazy" decoding="async"></span>
        <span class="idx${orig[i] !== i + 1 ? ' moved' : ''}"${orig[i] !== i + 1 ? ` title="Moved from ${orig[i]} to ${i + 1}"` : ''}>${orig[i] !== i + 1 ? `${orig[i]}→` : ''}${i + 1}</span>
        <span class="meta">${esc(f.file.name)}</span>
        <span class="meta dim">${f.w ? `${f.w}×${f.h} · ` : ''}${fmtBytes(f.file.size)}</span>
        <button type="button" class="kebab" data-op="menu" aria-label="Actions for frame ${i + 1}" aria-haspopup="true" aria-expanded="false"><svg data-icon="more" width="14" height="14" viewBox="0 0 24 24" aria-hidden="true" fill="currentColor"><circle cx="12" cy="5" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="12" cy="19" r="2"/></svg></button>
        <span class="ops" role="menu">
          <button type="button" class="op" role="menuitem" data-op="show" aria-label="Preview frame ${i + 1}" title="Preview"><svg data-icon="eye" width="15" height="15" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg><span>Preview</span></button>
          <button type="button" class="op" role="menuitem" data-op="replace" aria-label="Replace frame ${i + 1}" title="Replace"><svg data-icon="replace" width="15" height="15" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9a8 8 0 0 1 14-3l2 2"/><path d="M20 4v4h-4"/><path d="M20 15a8 8 0 0 1-14 3l-2-2"/><path d="M4 20v-4h4"/></svg><span>Replace</span></button>
          <button type="button" class="op danger" role="menuitem" data-op="del" aria-label="Delete frame ${i + 1}" title="Delete"><svg data-icon="trash" width="15" height="15" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/></svg><span>Delete</span></button>
        </span>
      </li>`).join('') + (n ? `<li class="add-tile"><button type="button" aria-label="Add frames"><svg data-icon="plus" width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M5 12h14M12 5v14"/></svg><span>Add frame</span></button></li>` : '');
    const total = this.frames.reduce((a, f) => a + f.file.size, 0);
    $('.count', this.el).textContent = n ? `${n} image${n === 1 ? '' : 's'} · ${fmtBytes(total)}` : '';
    this.applySelection();
    this.markCurrent();
  }

  markCurrent() {
    const cur = $('.thumb.current', this.el); const next = this.view.tab === 'source' ? $(`.thumb[data-i="${this.player.i}"]`, this.el) : null;
    if (cur !== next) { cur?.classList.remove('current'); next?.classList.add('current'); }
    // A frame the person picked (tile, timeline or arrow keys while paused) gets a brand outline, and its
    // details show under the Preview title. Playing again clears both.
    const i = this.player.i; const f = this.frames[i];
    const picked = !!(this.picked && f && this.view.tab === 'source' && !this.player.playing);
    const was = $('.thumb.picked', this.el); const now = picked ? next : null;
    if (was !== now) { was?.classList.remove('picked'); now?.classList.add('picked'); }
    const info = $('.pv-frame-info', this.el); if (!info) return;
    info.hidden = !picked;
    if (picked) info.textContent = `Frame ${i + 1} of ${this.frames.length} · ${f.file.name}${f.w ? ` · ${f.w}×${f.h}` : ''} · ${fmtBytes(f.file.size)}`;
  }

  /* --- preview player (source frames) --- */
  async loadPlayer() {
    const token = (this.playerToken = Symbol('load'));
    const imgs = await Promise.all(this.frames.map((f) => new Promise((res) => {
      const im = new Image(); im.decoding = 'async'; im.file = f.file; im.onload = () => res(im); im.onerror = () => res(null); im.src = f.url;
    })));
    if (token !== this.playerToken) return;
    this.sourceImgs = imgs;
    imgs.forEach((im, k) => { if (im && this.frames[k]) { this.frames[k].w = im.naturalWidth; this.frames[k].h = im.naturalHeight; } });
    const first = imgs.find(Boolean);
    $('.strip', this.el).style.setProperty('--ar', first ? `${first.naturalWidth} / ${first.naturalHeight}` : '1');
    this.renderStrip();
    if (this.settings.lock_aspect && first) {
      const f = $('.settings', this.el);
      if (f.width.value && !f.height.value) this.syncAspect('width'); else if (f.height.value && !f.width.value) this.syncAspect('height');
    }
    this.sizeCaption(); this.lottieCaption(); this.applyPlace();
    this.player.i = Math.min(this.player.i, Math.max(0, imgs.length - 1));
    this.showTab('source');
    this.makeLite(imgs, token);
  }

  /**
   * Big frames (over 1.5 megapixels) are shrunk once into small copies, so playing, scrubbing and dragging don't
   * decode the originals again and again. Exports and estimates always use the original files.
   * The copies share a budget: fewer frames get sharper copies, at most 3 megapixels each.
   */
  async makeLite(imgs, token) {
    const files = new Set(this.frames.map((f) => f.file));
    for (const [file, b] of this.lite) if (!files.has(file)) { b.close(); this.lite.delete(file); }
    const big = imgs.filter((im) => im && im.naturalWidth * im.naturalHeight > 1.5e6);
    const px = Math.min(3e6, Math.max(2.5e5, 1.2e8 / (big.length || 1)));
    for (const im of big) {
      if (this.lite.has(im.file)) continue;
      const k = Math.min(1, Math.sqrt(px / (im.naturalWidth * im.naturalHeight)));
      let b = null;
      try {
        b = await createImageBitmap(im.file, { resizeWidth: Math.max(1, Math.round(im.naturalWidth * k)), resizeHeight: Math.max(1, Math.round(im.naturalHeight * k)), resizeQuality: 'high' });
      } catch { /* SVG or a format this browser can't shrink: the original is drawn instead */ }
      if (token !== this.playerToken || !this.el.isConnected) { b?.close(); return; }
      if (b) this.lite.set(im.file, b);
    }
    if (big.length && this.view.tab === 'source') this.draw();
  }

  /** Draw the current frame of whatever the player holds: source images or decoded output frames. */
  draw() {
    const { imgs, i } = this.player; const c = $('.canvas', this.el);
    const im = imgs[i];
    const ctx = c.getContext('2d');
    if (!im) { ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, c.width, c.height); return; }
    if (this.view.tab === 'source' && this.drawPlaced(c, ctx, im)) { /* drawn at the export size and placement */ } else {
      const w = im.naturalWidth || im.width || 320; const h = im.naturalHeight || im.height || 200;
      if (c.width !== w || c.height !== h) { c.width = w; c.height = h; if (this.zoom !== 'fit') this.applyZoom(); }
      ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, w, h);
      ctx.drawImage(im, 0, 0, w, h);
    }
    $('.scrub', this.el).value = i;
    this.counter(i, imgs.length);
    this.markCurrent();
  }

  /**
   * Source frames as they will be exported: fitted into the output size, then moved, scaled and rotated.
   * While Move & scale is on, a margin around the frame shows the parts that will be cut off (dimmed), the
   * export frame gets a label like "@1x · 750 × 1624", and the picture gets a box with scale and rotate handles.
   */
  drawPlaced(c, ctx, im) {
    const out = this.frame1x(); if (!out) return false;
    const [W, H] = out; const sw = im.naturalWidth || im.width; const sh = im.naturalHeight || im.height;
    if (!sw || !sh) return false;
    const adjusting = this.placing;
    const fit = this.settings.fit || 'contain';
    const k0 = fit === 'cover' ? Math.max(W / sw, H / sh) : Math.min(W / sw, H / sh);
    let [rw, rh] = fit === 'stretch' ? [W, H] : [sw * k0, sh * k0];
    const p = this.place; rw *= p.scale; rh *= p.scale;
    // The margin grows so the picture's box and its handles stay reachable (fixed while dragging, so the
    // pointer maths does not shift under the finger), up to 1.5× the frame.
    let mx = 0;
    if (adjusting) {
      if (this.placeDragging && this.placeGeom) mx = this.placeGeom.mx;
      else {
        const t = (p.rotate * Math.PI) / 180; const ex = Math.abs(rw * Math.cos(t)) / 2 + Math.abs(rh * Math.sin(t)) / 2;
        const ey = Math.abs(rw * Math.sin(t)) / 2 + Math.abs(rh * Math.cos(t)) / 2;
        const need = Math.max(Math.abs(p.x * W) + ex - W / 2, Math.abs(p.y * H) + ey - H / 2) * 1.15 + 0.08 * Math.max(W, H);
        mx = Math.round(Math.min(1.5 * Math.max(W, H), Math.max(0.3 * Math.max(W, H), need)));
      }
    }
    const my = mx;
    const cw = W + 2 * mx; const ch = H + 2 * my;
    // While adjusting, only the pixels on screen are drawn (a big frame shown at 10% costs 10%), so dragging stays
    // quick. q = drawn pixels per frame pixel; everything below still works in frame pixels.
    let q = 1; let r = 0;
    if (adjusting) {
      const s = this.placeScale(cw, ch); r = 1 / s;
      q = Math.min(s <= 1 ? s * (window.devicePixelRatio || 1) : 1, Math.sqrt(6e6 / (cw * ch)));
      this.sizePlaceCanvas(c, cw, ch, s, q);
    } else if (c.width !== cw || c.height !== ch) { c.width = cw; c.height = ch; if (this.zoom !== 'fit') this.applyZoom(); }
    c.classList.toggle('placing', !!adjusting);
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, c.width, c.height);
    ctx.setTransform(c.width / cw, 0, 0, c.height / ch, 0, 0);
    const C = { x: mx + W / 2 + p.x * W, y: my + H / 2 + p.y * H }; const th = (p.rotate * Math.PI) / 180;
    if (this.settings.flatten) { ctx.fillStyle = this.settings.background; ctx.fillRect(mx, my, W, H); }
    ctx.save();
    if (!adjusting) { ctx.beginPath(); ctx.rect(0, 0, W, H); ctx.clip(); }
    ctx.imageSmoothingQuality = 'high';
    ctx.translate(C.x, C.y); ctx.rotate(th); const pic = this.lite.get(im.file) || im;
    ctx.drawImage(adjusting && !this.player.playing ? this.screenCopy(pic, rw * q, rh * q) : pic, -rw / 2, -rh / 2, rw, rh);
    ctx.restore();
    r ||= cw / (c.getBoundingClientRect().width || cw); // frame pixels per screen pixel
    this.placeGeom = { mx, my, W, H, C, rw, rh, th, r, cw };
    if (!adjusting) return true;
    const accent = getComputedStyle(this.el).getPropertyValue('--accent').trim() || '#ff5a1f';
    ctx.save();
    // dim everything outside the export frame, then outline the frame in the brand colour
    ctx.fillStyle = 'rgba(12, 12, 14, 0.55)';
    ctx.beginPath(); ctx.rect(0, 0, cw, ch); ctx.rect(mx, my, W, H); ctx.fill('evenodd');
    const lw = 2 * r;
    ctx.strokeStyle = accent; ctx.lineWidth = lw; ctx.strokeRect(mx - lw / 2, my - lw / 2, W + lw, H + lw);
    // the picture's box: outline, corner handles (scale) and a round handle on a stem (rotate)
    // drawn in the text colour with a light halo, so it reads apart from the orange export frame on any background
    ctx.translate(C.x, C.y); ctx.rotate(th);
    const ink = getComputedStyle(this.el).getPropertyValue('--primary').trim() || '#111';
    const halo = getComputedStyle(this.el).getPropertyValue('--surface').trim() || '#fff';
    const stem = 26 * r; const hs = 10 * r;
    const box = () => {
      ctx.strokeRect(-rw / 2, -rh / 2, rw, rh);
      ctx.beginPath(); ctx.moveTo(0, -rh / 2); ctx.lineTo(0, -rh / 2 - stem + 6 * r); ctx.stroke();
    };
    ctx.strokeStyle = halo; ctx.lineWidth = 4 * r; box();
    ctx.strokeStyle = ink; ctx.lineWidth = 1.5 * r; box();
    ctx.fillStyle = halo;
    ctx.beginPath(); ctx.arc(0, -rh / 2 - stem, 6 * r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      ctx.fillRect((sx * rw) / 2 - hs / 2, (sy * rh) / 2 - hs / 2, hs, hs); ctx.strokeRect((sx * rw) / 2 - hs / 2, (sy * rh) / 2 - hs / 2, hs, hs);
    }
    ctx.restore();
    ctx.save();
    // frame label above its top-left corner
    const text = `@1x · ${W} × ${H}`;
    ctx.font = `600 ${12 * r}px ${getComputedStyle(this.el).fontFamily}`;
    const tw = ctx.measureText(text).width; const ph = 20 * r; const py = Math.max(0, my - ph - 6 * r);
    ctx.fillStyle = accent; ctx.beginPath(); ctx.roundRect?.(mx - lw, py, tw + 16 * r, ph, 5 * r); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.textBaseline = 'middle'; ctx.fillText(text, mx - lw + 8 * r, py + ph / 2 + 0.5 * r);
    ctx.restore();
    return true;
  }

  /** Screen pixels per frame pixel while Move & scale is on: the zoom chosen, or what fits the stage. */
  placeScale(cw, ch) {
    if (this.zoom !== 'fit') return this.zoom;
    const stage = $('.stage', this.el); const cs = getComputedStyle(stage);
    const w = stage.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    const h = stage.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
    return Math.min(1, Math.max(1, w) / cw, Math.max(1, h) / ch);
  }

  sizePlaceCanvas(c, cw, ch, s, q) {
    const w = Math.max(1, Math.round(cw * q)); const h = Math.max(1, Math.round(ch * q));
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    const key = `${cw * s}x${ch * s}`;
    if (this.placeSize === key) return;
    this.placeSize = key; c.dataset.w = cw;
    this.keepMiddle(() => { c.style.width = `${cw * s}px`; c.style.height = `${ch * s}px`; c.style.maxWidth = 'none'; c.style.maxHeight = 'none'; });
    $('.zoom-pct', this.el).textContent = `${Math.round(s * 100) || 1}%`;
  }

  /** The paused picture at about the size it is shown, kept while dragging so each step draws few pixels. */
  screenCopy(pic, w, h) {
    const sw = pic.naturalWidth || pic.width; const sh = pic.naturalHeight || pic.height; const old = this.shrunk;
    const near = old?.pic === pic && old.c.width >= Math.min(sw, w) * 0.99 && old.c.width <= Math.max(64, w * 4) && old.c.height >= Math.min(sh, h) * 0.99;
    if (near) return old.c;
    const cw = Math.max(1, Math.min(sw, Math.ceil(w * 1.5))); const ch = Math.max(1, Math.min(sh, Math.ceil(h * 1.5)));
    if (cw * ch > sw * sh * 0.6 && pic instanceof ImageBitmap) return pic;
    const c = document.createElement('canvas'); c.width = cw; c.height = ch;
    const x = c.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(pic, 0, 0, cw, ch);
    this.shrunk = { pic, c };
    return c;
  }

  /**
   * The preview's frame is always the @1x size: the size asked for divided by the density the frames are drawn
   * at (Source: @3x → a third). Export scales (@2x, @3x …) multiply up from it; placement is kept as fractions
   * of the frame, so it lands the same at every scale.
   */
  frame1x() {
    const want = this.wantedSize(); if (!want) return null;
    const base = this.settings.base_density || 1;
    return limitSize(want[0] / base, want[1] / base);
  }

  /* --- Move & scale: drag inside to move, corners to scale, the round handle to rotate; used by the export --- */
  wirePlace() {
    const el = this.el; const c = $('.canvas', el);
    const ptrs = new Map(); let drag = null;
    const toCanvas = (e) => { const b = c.getBoundingClientRect(); const r = (this.placeGeom?.cw || c.width) / (b.width || c.width); return { x: (e.clientX - b.left) * r, y: (e.clientY - b.top) * r }; };
    const local = (P, g) => { const dx = P.x - g.C.x; const dy = P.y - g.C.y; return { x: dx * Math.cos(g.th) + dy * Math.sin(g.th), y: -dx * Math.sin(g.th) + dy * Math.cos(g.th) }; };
    const world = (L, g, C = g.C) => ({ x: C.x + L.x * Math.cos(g.th) - L.y * Math.sin(g.th), y: C.y + L.x * Math.sin(g.th) + L.y * Math.cos(g.th) });
    const hit = (P) => {
      const g = this.placeGeom; if (!g) return { kind: 'move' };
      const L = local(P, g); const near = 12 * g.r;
      if (Math.hypot(L.x, L.y + g.rh / 2 + 26 * g.r) < near) return { kind: 'rotate' };
      for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) if (Math.hypot(L.x - (sx * g.rw) / 2, L.y - (sy * g.rh) / 2) < near) return { kind: 'corner', sx, sy };
      return { kind: 'move' };
    };
    const cursor = (h) => (h.kind === 'rotate' ? 'crosshair' : h.kind === 'corner' ? (h.sx * h.sy > 0 ? 'nwse-resize' : 'nesw-resize') : 'move');
    $('.est-btn', el).onclick = () => this.runEstimate(); $('.est-cancel', el).onclick = () => this.cancelEstimate();
    new ResizeObserver(() => { if (this.placing && this.zoom === 'fit') this.draw(); }).observe($('.stage', el));
    $('.place-btn', el).onclick = () => this.setPlacing(!this.placing);
    $('.place-done', el).onclick = () => this.setPlacing(false);
    $('.place-reset', el).onclick = () => this.setPlace({ scale: 1, x: 0, y: 0, rotate: 0 });
    $('.place-center', el).onclick = () => this.setPlace({ ...this.place, x: 0, y: 0 });
    // the margin around the frame stays put while a slider moves, and settles when it is let go
    $('.place-scale', el).oninput = (e) => { this.placeDragging = true; this.setPlace({ ...this.place, scale: Number(e.target.value) / 100 }, true); };
    $('.place-rotate', el).oninput = (e) => { this.placeDragging = true; this.setPlace({ ...this.place, rotate: Number(e.target.value) }, true); };
    const settle = () => { clearTimeout(this.wheelTimer); this.wheelTimer = 0; this.placeDragging = false; this.draw(); this.placeChanged(); };
    for (const s of ['.place-scale', '.place-rotate']) $(s, el).onchange = settle;
    c.addEventListener('pointerdown', (e) => {
      if (!this.placing || !this.placeGeom) return;
      c.setPointerCapture(e.pointerId); ptrs.set(e.pointerId, toCanvas(e)); e.preventDefault();
      this.placeDragging = true;
      const g = { ...this.placeGeom }; const P = toCanvas(e);
      if (ptrs.size >= 2) { const [a, b] = [...ptrs.values()]; drag = { kind: 'pinch', place: { ...this.place }, d0: Math.hypot(a.x - b.x, a.y - b.y) || 1 }; return; }
      const h = hit(P);
      drag = { ...h, place: { ...this.place }, g, P0: P };
      if (h.kind === 'corner') {
        drag.A = world({ x: (-h.sx * g.rw) / 2, y: (-h.sy * g.rh) / 2 }, g);
        const D = world({ x: (h.sx * g.rw) / 2, y: (h.sy * g.rh) / 2 }, g);
        drag.len0 = Math.hypot(D.x - drag.A.x, D.y - drag.A.y) || 1; drag.u = { x: (D.x - drag.A.x) / drag.len0, y: (D.y - drag.A.y) / drag.len0 };
      }
      if (h.kind === 'rotate') drag.a0 = Math.atan2(P.y - g.C.y, P.x - g.C.x);
    });
    c.addEventListener('pointermove', (e) => {
      if (!this.placing) return;
      const P = toCanvas(e);
      if (!drag || !ptrs.has(e.pointerId)) { c.style.cursor = cursor(hit(P)); return; }
      ptrs.set(e.pointerId, P);
      const { W, H, mx, my } = drag.g || this.placeGeom; const st = drag.place;
      if (drag.kind === 'pinch') {
        const [a, b] = [...ptrs.values()]; if (!b) return;
        this.setPlace({ ...st, scale: st.scale * ((Math.hypot(a.x - b.x, a.y - b.y) || 1) / drag.d0) }, true);
      } else if (drag.kind === 'move') {
        this.setPlace({ ...st, x: st.x + (P.x - drag.P0.x) / W, y: st.y + (P.y - drag.P0.y) / H }, true);
      } else if (drag.kind === 'corner') {
        // the opposite corner stays put; proportions are kept
        const len = Math.max(drag.len0 * 0.02, (P.x - drag.A.x) * drag.u.x + (P.y - drag.A.y) * drag.u.y);
        const Cn = { x: drag.A.x + (drag.u.x * len) / 2, y: drag.A.y + (drag.u.y * len) / 2 };
        this.setPlace({ ...st, scale: (st.scale * len) / drag.len0, x: (Cn.x - mx - W / 2) / W, y: (Cn.y - my - H / 2) / H }, true);
      } else if (drag.kind === 'rotate') {
        const a = Math.atan2(P.y - drag.g.C.y, P.x - drag.g.C.x);
        let deg = st.rotate + ((a - drag.a0) * 180) / Math.PI;
        if (e.shiftKey) deg = Math.round(deg / 15) * 15; // Shift snaps to 15°
        this.setPlace({ ...st, rotate: deg }, true);
      }
    });
    const up = (e) => {
      if (!ptrs.delete(e.pointerId)) return;
      if (!this.placing) { drag = null; return; } // closed in the middle of a drag
      if (!ptrs.size) { drag = null; settle(); } else if (drag?.kind === 'pinch') {
        const [P] = [...ptrs.values()]; drag = { kind: 'move', place: { ...this.place }, g: { ...this.placeGeom }, P0: P };
      }
    };
    c.addEventListener('pointerup', up); c.addEventListener('pointercancel', up);
    c.addEventListener('wheel', (e) => {
      if (!this.placing) return;
      e.preventDefault();
      this.placeDragging = true; clearTimeout(this.wheelTimer);
      this.wheelTimer = setTimeout(() => { if (ptrs.size) return; settle(); }, 180);
      this.setPlace({ ...this.place, scale: this.place.scale * Math.exp(-e.deltaY * 0.0015) }, true);
    }, { passive: false });
    c.addEventListener('keydown', (e) => {
      if (!this.placing || !this.placeGeom) return;
      const { W, H } = this.placeGeom; const step = e.shiftKey ? 10 : 1; const p = { ...this.place };
      if (e.key === 'ArrowLeft') p.x -= step / W; else if (e.key === 'ArrowRight') p.x += step / W;
      else if (e.key === 'ArrowUp') p.y -= step / H; else if (e.key === 'ArrowDown') p.y += step / H;
      else if (e.key === '+' || e.key === '=') p.scale *= 1.05; else if (e.key === '-') p.scale /= 1.05;
      else if (e.key === '[') p.rotate -= step; else if (e.key === ']') p.rotate += step;
      else if (e.key === 'Escape' || e.key === 'Enter') { this.setPlacing(false); e.preventDefault(); return; } else return;
      e.preventDefault(); this.setPlace(p);
    });
  }

  setPlacing(on) {
    this.placing = on;
    if (on && this.view.tab !== 'source') this.showTab('source');
    const c = $('.canvas', this.el);
    $('.place-bar', this.el).hidden = !on;
    $('.place-btn', this.el).setAttribute('aria-expanded', String(on)); $('.place-panel', this.el).classList.toggle('open', on);
    c.tabIndex = on ? 0 : -1;
    if (!on) { c.style.cursor = ''; c.classList.remove('placing'); this.placeDragging = false; this.placeSize = ''; this.shrunk = null; delete c.dataset.w; c.style.height = '';
      if (this.wheelTimer) { clearTimeout(this.wheelTimer); this.wheelTimer = 0; this.placeChanged(); }
    }
    c.setAttribute('aria-label', on ? 'Move & scale: drag to move, scroll or pinch to scale, arrow keys to nudge' : 'Animation preview');
    this.applyPlace(); if (on) this.draw(); else this.keepMiddle(() => { this.draw(); this.applyZoom(); });
    if (on) c.focus({ preventScroll: true });
  }

  /** @param live while dragging: redraw only, stale files are marked on the drop */
  setPlace(p, live = false) {
    this.place = normPlace(p);
    if (live) { // many moves can arrive between two screen updates: draw once per update
      this.placeFrame ||= requestAnimationFrame(() => { this.placeFrame = 0; this.draw(); this.applyPlace(); });
      return;
    }
    this.draw(); this.applyPlace(); this.placeChanged();
  }

  placeChanged() {
    this.markDirty();
    if (this.status === 'done') this.status = 'ready'; // results are now stale
    this.update(); this.estimateState();
  }

  applyPlace() {
    const p = this.place; const el = this.el; const pct = Math.round(p.scale * 100);
    const r = $('.place-scale', el); r.value = String(Math.min(Number(r.max), Math.max(Number(r.min), pct)));
    r.style.setProperty('--v', `${((Number(r.value) - r.min) / (r.max - r.min)) * 100}%`);
    $('.place-val', el).textContent = `${pct}%`;
    const rr = $('.place-rotate', el); rr.value = String(Math.round(p.rotate));
    rr.style.setProperty('--v', `${((Number(rr.value) + 180) / 360) * 100}%`);
    $('.place-rot-val', el).textContent = `${Math.round(p.rotate * 10) / 10}°`;
    const g = this.frame1x();
    $('.place-pos', el).textContent = g ? `X ${Math.round(p.x * g[0])} · Y ${Math.round(p.y * g[1])} px` : '';
    const changed = !isIdentityPlace(p);
    $('.place-btn', el).classList.toggle('changed', changed);
    $('.place-sum', el).textContent = changed ? `${pct}%${g ? ` · X ${Math.round(p.x * g[0])} · Y ${Math.round(p.y * g[1])} px` : ''}${p.rotate ? ` · ${Math.round(p.rotate * 10) / 10}°` : ''}` : 'As fitted, centred';
    $('.place-reset', el).disabled = !changed;
  }

  counter(i, n) {
    const pad = (v) => String(v).padStart(3, '0');
    $('.live-fps', this.el).innerHTML = `<b>${pad(Math.min(i + 1, n || 1))}</b> / ${pad(n || 1)}`;
    $('.scrub', this.el).style.setProperty('--p', `${n > 1 ? (Math.min(i, n - 1) / (n - 1)) * 100 : 0}%`);
  }

  setPlaying(on) {
    this.player.playing = on;
    if (on) this.picked = false;
    this.markCurrent();
    const btn = $('.play', this.el);
    btn.classList.toggle('playing', on);
    btn.setAttribute('aria-label', on ? 'Pause' : 'Play');
  }

  togglePlay(force) {
    const p = this.player;
    const on = force ?? !p.playing;
    if (this.view.mode === 'lottie') { if (on) this.dotLottie?.play(); else this.dotLottie?.pause(); this.setPlaying(on); return; }
    if (this.view.mode === 'img') return;
    this.setPlaying(on);
    if (!on) return;
    p.last = performance.now(); p.acc = 0; p.plays = 0;
    if (p.ended) { p.i = 0; p.ended = false; }
    const loop = Symbol('loop'); p.loop = loop;
    const step = (now) => {
      if (!p.playing || p.loop !== loop || !this.el.isConnected || !p.imgs.length) return;
      p.acc += now - p.last; p.last = now;
      // per-frame durations for decoded outputs, the card's fps for source frames
      const dur = () => (p.durs ? Math.max(10, p.durs[p.i] || 100) : 1000 / Math.max(0.1, this.settings.fps || 24));
      let moved = false;
      const times = p.durs ? 0 : this.settings.loop_count || 0;
      for (let guard = 0; p.acc >= dur() && guard < 1000; guard++) {
        p.acc -= dur();
        if (p.i + 1 >= p.imgs.length) {
          p.plays += 1;
          if (times && p.plays >= times) { p.ended = true; this.setPlaying(false); this.draw(); return; }
        }
        p.i = (p.i + 1) % p.imgs.length; moved = true;
      }
      if (moved) this.draw();
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  /* --- zoom --- */
  activeView() {
    const el = this.el;
    return [$('.canvas', el), $('.out-img', el), $('.lottie-canvas', el)].find((x) => !x.hidden);
  }

  applyZoom() {
    this.keepMiddle(() => {
      this.setZoom();
      // zoomed in, the box grows with the picture (CSS caps it)
      const v = this.activeView();
      if (this.zoom !== 'fit' && v) $('.stage', this.el).style.setProperty('--zoom-h', `${Math.ceil(v.getBoundingClientRect().height)}px`);
    });
  }

  /** Change the picture's size on screen without losing the spot in the middle of the box. */
  keepMiddle(change) {
    if (this.inKeep) { change(); return; }
    this.inKeep = true;
    const g = $('.stage', this.el); const from = this.shownZoom;
    const dx = g.scrollLeft + g.clientWidth / 2 - g.scrollWidth / 2; const dy = g.scrollTop + g.clientHeight / 2 - g.scrollHeight / 2;
    change();
    this.inKeep = false; this.shownZoom = this.zoom === 'fit' ? 0 : this.zoom;
    if (!this.shownZoom) return;
    const k = from ? this.shownZoom / from : 0;
    g.scrollLeft = g.scrollWidth / 2 + dx * k - g.clientWidth / 2; g.scrollTop = g.scrollHeight / 2 + dy * k - g.clientHeight / 2;
  }

  setZoom() {
    const v = this.activeView(); const stage = $('.stage', this.el); const label = $('.zoom-fit', this.el);
    if (!v) return;
    if (this.placing && v === $('.canvas', this.el) && this.view.tab === 'source') { // drawPlaced sizes the canvas itself
      stage.classList.toggle('zoomed', this.zoom !== 'fit'); label.setAttribute('aria-pressed', String(this.zoom === 'fit')); this.draw(); return;
    }
    const nat = v.naturalWidth || v.width || 1;
    if (this.zoom === 'fit') {
      v.style.width = v === $('.lottie-canvas', this.el) ? `min(100%, ${nat}px)` : ''; v.style.maxWidth = ''; v.style.maxHeight = '';
      stage.classList.remove('zoomed');
    } else {
      v.style.width = `${Math.round(nat * this.zoom)}px`; v.style.maxWidth = 'none'; v.style.maxHeight = 'none';
      stage.classList.add('zoomed');
    }
    label.setAttribute('aria-pressed', String(this.zoom === 'fit'));
    const pct = () => { const w = v.getBoundingClientRect().width; $('.zoom-pct', this.el).textContent = `${Math.round(this.zoom === 'fit' ? (w / nat) * 100 : this.zoom * 100) || 100}%`; };
    pct(); requestAnimationFrame(pct);
  }

  stepZoom(dir) {
    const steps = [0.125, 0.25, 0.5, 1, 2, 4, 8];
    const v = this.activeView(); if (!v) return;
    const nat = v.naturalWidth || Number(v.dataset.w) || v.width || 1;
    const cur = this.zoom === 'fit' ? (v.getBoundingClientRect().width || nat) / nat : this.zoom;
    const next = dir > 0 ? steps.find((z) => z > cur + 1e-3) : [...steps].reverse().find((z) => z < cur - 1e-3);
    this.zoom = next ?? (dir > 0 ? steps[steps.length - 1] : steps[0]);
    this.applyZoom();
  }

  /** Decode an animated PNG/WebP into frames + durations so it can be paused and scrubbed (ImageDecoder). */
  async decodeOutput(o, url) {
    if (this.decoded.has(o.name)) return this.decoded.get(o.name);
    if (!('ImageDecoder' in window)) return null;
    try {
      const data = await (await fetch(url)).arrayBuffer();
      const type = o.format === 'webp' ? 'image/webp' : 'image/png';
      if (!(await ImageDecoder.isTypeSupported(type))) return null;
      const dec = new ImageDecoder({ data, type });
      await dec.tracks.ready;
      const n = dec.tracks.selectedTrack?.frameCount || 1;
      const imgs = []; const durs = [];
      for (let k = 0; k < n; k++) {
        const { image } = await dec.decode({ frameIndex: k });
        imgs.push(await createImageBitmap(image)); durs.push((image.duration || 100000) / 1000); image.close();
      }
      dec.close();
      const res = { imgs, durs };
      this.decoded.set(o.name, res);
      return res;
    } catch { return null; }
  }

  /* --- output tabs --- */
  renderTabs() {
    const tabs = $('.tabs', this.el);
    const outs = this.report?.outputs || [];
    if (!outs.length) { tabs.innerHTML = ''; return; }
    tabs.innerHTML = [`<button type="button" class="tab" role="tab" data-tab="source">Source</button>`,
      ...outs.map((o) => `<button type="button" class="tab" role="tab" data-tab="${esc(o.name)}">${esc(FMT_LABEL[o.format] || o.format)}${this.multiSize() ? ` <small>${o.width}w</small>` : ''}</button>`)].join('');
    tabs.onclick = (e) => { const t = e.target.closest('.tab'); if (t) this.showTab(t.dataset.tab); };
  }

  async showTab(name) {
    const el = this.el; const p = this.player;
    const token = (this.tabToken = Symbol('tab'));
    $$('.tab', el).forEach((t) => t.setAttribute('aria-selected', String(t.dataset.tab === name)));
    $$('.result', el).forEach((row) => row.classList.toggle('current', row.dataset.name === name));
    const canvas = $('.canvas', el); const img = $('.out-img', el); const lc = $('.lottie-canvas', el); const msg = $('.stage-msg', el);
    const play = $('.play', el); const scrub = $('.scrub', el);
    this.togglePlay(false);
    if (name !== 'source' && this.placing) this.setPlacing(false); // a finished file can't be moved, only the frames
    this.dotLottie?.destroy?.(); this.dotLottie = null;
    canvas.hidden = true; img.hidden = true; lc.hidden = true; msg.hidden = true;
    play.disabled = false; scrub.disabled = false;
    this.view = { tab: name, mode: 'frames' };
    { const o = this.report?.outputs.find((x) => x.name === name); $('.view-name', el).textContent = o ? `${FMT_LABEL[o.format] || o.format}${this.multiSize() ? ` ${o.width}w` : ''}` : 'Preview'; }
    const autoplay = () => { if (p.imgs.length > 1 && !reducedMotion) this.togglePlay(true); };

    if (name === 'source') {
      if (!this.frames.length) { msg.hidden = false; msg.textContent = 'Add frames to preview them here.'; return; }
      p.imgs = this.sourceImgs; p.durs = null; p.i = Math.min(p.i, Math.max(0, p.imgs.length - 1));
      canvas.hidden = false; scrub.max = Math.max(0, p.imgs.length - 1);
      this.draw(); this.applyZoom(); autoplay();
      return;
    }
    const o = this.report?.outputs.find((x) => x.name === name);
    if (!o) return;
    const url = withToken(`${o.url}`);
    if (o.format === 'apng' || o.format === 'webp') {
      msg.hidden = false; msg.textContent = 'Loading…';
      const d = await this.decodeOutput(o, url);
      if (token !== this.tabToken) return;
      msg.hidden = true;
      if (d) {
        p.imgs = d.imgs; p.durs = d.durs; p.i = 0; canvas.hidden = false; scrub.max = Math.max(0, d.imgs.length - 1);
        this.draw(); this.applyZoom(); autoplay();
      } else {
        // No ImageDecoder (older browsers): show the file itself; it plays but cannot be paused.
        this.view.mode = 'img'; img.src = url; img.hidden = false; play.disabled = true; scrub.disabled = true;
        $('.live-fps', el).textContent = 'Playing';
        img.onload = () => this.applyZoom();
      }
      return;
    }
    this.view.mode = 'lottie';
    msg.hidden = false; msg.textContent = 'Loading Lottie player…';
    try {
      const { DotLottie } = await import(DOTLOTTIE_URL);
      if (token !== this.tabToken) return;
      DotLottie.setWasmUrl(DOTLOTTIE_WASM);
      const st = o.width ? o : this.report.stats;
      lc.width = st.width; lc.height = st.height;
      lc.hidden = false; msg.hidden = true; this.applyZoom();
      const dl = new DotLottie({ canvas: lc, src: url, autoplay: !reducedMotion, loop: true });
      this.dotLottie = dl;
      this.setPlaying(!reducedMotion);
      dl.addEventListener?.('load', () => { const n = Math.round(dl.totalFrames || 1); scrub.max = Math.max(0, n - 1); this.counter(0, n); });
      dl.addEventListener?.('frame', (e) => { const f = Math.floor(e.currentFrame ?? dl.currentFrame ?? 0); scrub.value = f; this.counter(f, Number(scrub.max) + 1); });
      dl.addEventListener?.('loadError', () => { msg.hidden = false; msg.textContent = 'The Lottie player could not load this file.'; });
    } catch {
      msg.hidden = false; msg.textContent = 'The Lottie player could not start in this browser. Download the file to view it.';
    }
  }

  /* --- generation --- */
  buildSettings() {
    const s = this.settings;
    return {
      name: this.name, fps: s.fps, loop_count: s.loop_count, quality: s.quality, effort: s.effort, formats: s.formats,
      width: s.width, height: s.height, scale_pct: s.scale_pct, fit: s.fit, background: s.flatten ? s.background : null,
      max_colors: s.max_colors, dither: s.dither, delta: s.delta, dedupe: s.dedupe, reverse: s.reverse, pingpong: s.pingpong,
      target_kb: s.target_kb, lottie_image: s.lottie_image, lottie_detail: s.lottie_detail, sizes: this.extraFactors(), skip_main: this.skipsMain(), place: this.place,
      // name files @2x/@3x when sizes come only from the density chips
      base_density: s.densities?.length && !parseSizes(s.sizes).length ? (s.base_density || 1) : null,
    };
  }

  canGenerate() { return this.frames.length > 0 && this.settings.formats.length > 0 && this.status !== 'running' && this.status !== 'queued'; }

  async generate() {
    if (!this.canGenerate()) {
      if (!this.settings.formats.length) this.showError('Pick at least one output format.');
      return;
    }
    const total = this.frames.reduce((a, f) => a + f.file.size, 0);
    if (info.max_upload_mb && total > info.max_upload_mb * 1048576) {
      this.showError(`These frames are ${fmtBytes(total)}; this server accepts up to ${info.max_upload_mb} MB per card. Remove frames or split them across cards.`);
      return;
    }
    this.decoded.clear();
    this.status = 'queued'; this.report = null; this.error = null; this.update(); this.renderResults();
    const progress = $('.progress', this.el); progress.hidden = false;
    this.setProgress(0, 'uploading');
    try {
      const fd = new FormData();
      fd.append('settings', JSON.stringify(this.buildSettings()));
      for (const f of this.frames) fd.append('frames', f.file, f.file.name);
      const { id } = await (await api('/api/jobs', { method: 'POST', body: fd })).json();
      this.job = id;
      for (;;) {
        await new Promise((r) => setTimeout(r, 400));
        if (this.cancelled) throw new Error('cancelled');
        const st = await (await api(`/api/jobs/${id}`)).json();
        this.status = st.status === 'done' ? 'done' : st.status === 'error' ? 'error' : st.status;
        this.setProgress(st.progress, st.stage);
        this.update();
        if (st.status === 'done') { this.report = st.report; this.expiresAt = Date.now() + (st.expires_in ?? 3600) * 1000; break; }
        if (st.status === 'error') throw new Error(st.error || 'Encoding failed');
      }
    } catch (e) {
      if (this.cancelled) { this.status = this.frames.length ? 'ready' : 'empty'; this.error = null; }
      else { this.status = 'error'; this.error = e.message || String(e); }
    }
    this.cancelled = false;
    progress.hidden = true;
    this.update(); this.renderResults(); this.renderTabs(); updateGlobal();
    if (this.report?.outputs?.length) this.showTab(this.report.outputs[0].name);
  }

  /** Stop waiting for the export and delete it on the server. */
  cancel() {
    if (this.status !== 'running' && this.status !== 'queued') return;
    this.cancelled = true;
    if (this.job) { api(`/api/jobs/${this.job}`, { method: 'DELETE' }).catch(() => {}); this.job = null; }
  }

  /** How many files Export makes: formats × sizes. */
  assetCount() { const n = this.exportSizes().length; return this.settings.formats.length * (n || (this.skipsMain() ? 0 : 1) + this.extraFactors().length || 1); }

  setProgress(p, stage) {
    $('.progress .bar', this.el).style.width = `${Math.round((p || 0) * 100)}%`;
    $('.stage-label', this.el).textContent = `${Math.round((p || 0) * 100)}% · ${stage || ''}`;
  }

  showError(msg) { this.error = msg; this.renderResults(); }

  multiSize() { const o = this.report?.outputs || []; return new Set(o.map((x) => `${x.width}x${x.height}`)).size > 1; }

  renderResults() {
    const box = $('.results', this.el);
    const src = this.frames.reduce((a, f) => a + f.file.size, 0);
    const parts = [];
    if (this.error) parts.push(`<p class="error" role="alert">${esc(this.error)}</p>`);
    const r = this.report;
    $('.results-head', this.el).hidden = !r?.outputs?.length;
    this.tickExpiry();
    if (r) {
      const multi = this.multiSize();
      const ICON = {
        eye: '<svg data-icon="play" width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 4.5v15l13-7.5z"/></svg>',
        down: '<svg data-icon="download" width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg>',
        del: '<svg data-icon="trash" width="14" height="14" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/></svg>',
      };
      // One box per size. With several sizes each box folds; on phones only the first starts open.
      const wide = matchMedia('(min-width: 641px)').matches;
      const groups = new Map();
      for (const o of r.outputs) {
        const g = `${o.width}×${o.height}`;
        if (!groups.has(g)) groups.set(g, { n: 0, bytes: 0 });
        groups.get(g).n += 1; groups.get(g).bytes += o.size;
      }
      this.groupOpen ??= new Map();
      let group = null; let gi = 0;
      const close = () => { if (group !== null) parts.push(multi ? '</details>' : '</div>'); };
      for (const o of r.outputs) {
        const g = multi ? `${o.width}×${o.height}` : '';
        if (g !== group) {
          close(); group = g;
          if (multi) {
            const open = this.groupOpen.get(g) ?? (wide || gi === 0); gi += 1;
            const info = groups.get(g);
            parts.push(`<details class="file-list" data-group="${g}"${open ? ' open' : ''}><summary class="group-head"><span>${g} px</span><span class="group-meta">${info.n} file${info.n === 1 ? '' : 's'} · ${fmtBytes(info.bytes)}</span></summary>`);
          } else parts.push('<div class="file-list">');
        }
        const saved = src ? Math.round((1 - o.size / src) * 100) : 0;
        const fmt = FMT_LABEL[o.format] || o.format;
        parts.push(`<div class="result" data-name="${esc(o.name)}">
          <span class="badge">${esc(fmt)}</span>
          <span class="fmain">
            <span class="fname" title="${esc(o.name)}"><span class="base">${esc(o.name.replace(/(?:@[\d.]+x|-\d+x\d+)?\.[^.]+$/, ''))}</span><span class="ext">${esc((o.name.match(/(?:@[\d.]+x|-\d+x\d+)?\.[^.]+$/) || [''])[0])}</span></span>
            <span class="sz">${fmtBytes(o.size)} · <span class="saved ${saved < 0 ? 'neg' : ''}" title="${saved >= 0 ? `${saved}% smaller than your frames` : `${-saved}% larger than your frames`}">${saved >= 0 ? `−${saved}%` : `+${-saved}%`}</span><span class="extra"> · q${o.quality} · ${fmtMs(o.encode_ms)}</span></span>
            ${o.note ? `<span class="note">${esc(o.note)}</span>` : ''}
          </span>
          <span class="btns">
            <button type="button" class="btn ghost icon-sm" data-preview="${esc(o.name)}" aria-label="Preview ${esc(o.name)}" title="Preview">${ICON.eye}</button>
            <a class="btn ghost icon-sm" href="${esc(withToken(o.url))}" download="${esc(o.name)}" title="Download">${ICON.down}<span class="sr-only">Download ${esc(o.name)}</span></a>
            <button type="button" class="btn ghost icon-sm danger" data-delete="${esc(o.name)}" aria-label="Delete ${esc(o.name)}" title="Delete this file">${ICON.del}</button>
          </span>
        </div>`);
      }
      close();
      // One note per kind: with several export sizes the same note comes back once per size, only the numbers differ.
      const seen = new Set();
      for (const w of r.warnings) {
        const key = w.replace(/[\d.,]+/g, '#'); if (seen.has(key)) continue; seen.add(key);
        parts.push(`<p class="warn">⚠ ${esc(w)}</p>`);
      }
      if (r.outputs.length) {
        const st = r.stats; const played = st.frames_timeline && st.frames_timeline !== st.frames_in ? ` → ${st.frames_timeline} with bounce` : '';
        parts.push(`<p class="sz summary">${st.frames_in} frames${played} → ${st.frames_unique} unique · ${st.width}×${st.height} · ${fmtMs(st.total_ms)} total</p>`);
      }
    }
    box.innerHTML = parts.join('');
    $$('details.file-list', box).forEach((d) => d.addEventListener('toggle', () => this.groupOpen.set(d.dataset.group, d.open)));
    const cur = $('.tab[aria-selected="true"]', this.el)?.dataset.tab;
    $$('.result', box).forEach((row) => row.classList.toggle('current', row.dataset.name === cur));
    box.onclick = (e) => {
      const p = e.target.closest('[data-preview]'); if (p) { this.showTab(p.dataset.preview); $('.player', this.el).scrollIntoView({ block: 'nearest', behavior: reducedMotion ? 'auto' : 'smooth' }); return; }
      const d = e.target.closest('[data-delete]'); if (d) this.deleteOutput(d.dataset.delete);
    };
  }

  /** Show when the server deletes these files; once they are gone, say so and drop the stale list. */
  tickExpiry() {
    const el = $('.expiry', this.el);
    if (!this.report || !this.expiresAt) { el.textContent = ''; return; }
    const left = this.expiresAt - Date.now();
    if (left <= 0) {
      this.report = null; this.job = null; this.decoded.clear(); this.expiresAt = 0;
      if (this.status === 'done') this.status = this.frames.length ? 'ready' : 'empty';
      this.error = null; this.renderResults(); this.renderTabs(); this.showTab('source'); this.update(); updateGlobal();
      $('.gen-hint', this.el).textContent = 'The generated files were deleted after 1 hour. Generate again to get them back.';
      return;
    }
    const min = Math.ceil(left / 60000);
    const at = new Date(this.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    el.textContent = `deleted at ${at} (in ${min} min)`;
    el.classList.toggle('soon', min <= 5);
  }

  async deleteOutput(name) {
    if (!this.report || !this.job) return;
    try { await api(`/api/jobs/${this.job}/files/${encodeURIComponent(name)}`, { method: 'DELETE' }); } catch { /* already gone on the server */ }
    this.report.outputs = this.report.outputs.filter((o) => o.name !== name);
    if (!this.report.outputs.length) { this.clearResults(); return; }
    this.renderResults(); this.renderTabs();
    if ($('.tab[aria-selected="true"]', this.el) == null) this.showTab('source');
    updateGlobal();
  }

  async clearResults() {
    if (this.job) api(`/api/jobs/${this.job}`, { method: 'DELETE' }).catch(() => {});
    this.job = null; this.report = null; this.error = null; this.decoded.clear(); this.groupOpen = null;
    if (this.status === 'done' || this.status === 'error') this.status = this.frames.length ? 'ready' : 'empty';
    this.renderResults(); this.renderTabs(); this.showTab('source'); this.update(); updateGlobal();
  }

  update() {
    const pill = $('.pill', this.el);
    const labels = { empty: 'Empty', ready: 'Ready', queued: 'Queued', running: 'Encoding', done: 'Done', error: 'Error' };
    pill.dataset.state = this.status; pill.textContent = labels[this.status] || this.status;
    this.updateSave(); this.playSummary(); this.applyPaste();
    const lottie = this.settings.formats.some((f) => f === 'lottie' || f === 'dotlottie'); // both keep pictures inside
    $('.lottie-row', this.el).hidden = !lottie; if (lottie) this.lottieCaption(); $('.fill-colour', this.el).hidden = !this.settings.flatten;
    const gen = $('.generate', this.el); gen.disabled = !this.canGenerate();
    $('.add-format-wrap', this.el).hidden = this.settings.formats.length >= 4;
    const busy = this.status === 'running' || this.status === 'queued'; const k = this.assetCount();
    gen.innerHTML = `<span>${busy ? 'Exporting…' : this.status === 'done' && k ? 'Export again' : k ? `Export ${k} ${k === 1 ? 'asset' : 'assets'}` : 'Export'}</span>`;
    const cx = $('.cancel-job', this.el); cx.disabled = !busy; cx.hidden = !busy; cx.title = busy ? 'Stop this export' : 'Stops an export while it runs';
    this.el.classList.toggle('no-frames', !this.frames.length);
    const hint = !this.frames.length ? 'Add frames above to generate.'
      : !this.settings.formats.length ? 'Pick at least one output format.' : '';
    $('.gen-hint', this.el).textContent = hint;
    this.el.setAttribute('aria-label', `Project ${this.name}`);
  }

  destroy() {
    this.player.playing = false;
    this.dotLottie?.destroy?.();
    this.dropUndo(); this.frames.forEach((f) => URL.revokeObjectURL(f.url));
    if (this.job) api(`/api/jobs/${this.job}`, { method: 'DELETE' }).catch(() => {});
    this.el.remove();
  }
}

/* ---------- global ---------- */
function addCard(init, after) {
  const c = new Card(init);
  const host = $('#cards');
  if (after) { after.el.after(c.el); cards.splice(cards.indexOf(after) + 1, 0, c); } else { host.append(c.el); cards.push(c); }
  updateGlobal();
  return c;
}
function removeCard(c) {
  if (c.frames.length && !confirmRemove(c)) return;
  cards.splice(cards.indexOf(c), 1); c.destroy();
  if (!cards.length) addCard();
  updateGlobal();
}
function confirmRemove(c) { return window.confirm(`Remove “${c.name}” and its ${c.frames.length} frames?`); }

function updateGlobal() {
  const dl = $('#download-all'); if (dl) dl.disabled = !cards.some((c) => c.report && c.job);
  const ga = $('#generate-all'); if (ga) ga.disabled = !cards.some((c) => c.canGenerate() && c.status !== 'done');
}

async function generateAll() {
  // Cards that are already done with their current frames and settings are skipped.
  const queue = cards.filter((c) => c.canGenerate() && c.status !== 'done');
  queue.forEach((c) => { c.status = 'queued'; c.update(); });
  const workers = Math.max(1, Math.min(info.max_jobs || 2, queue.length));
  await Promise.all(Array.from({ length: workers }, async () => {
    for (let c = queue.shift(); c; c = queue.shift()) { c.status = 'ready'; await c.generate(); }
  }));
  updateGlobal();
}

function downloadAll() {
  const ids = cards.filter((c) => c.report && c.job).map((c) => c.job);
  if (!ids.length) return;
  const a = document.createElement('a');
  a.href = withToken(`/api/zip?ids=${ids.join(',')}`); a.download = 'janimate.zip';
  document.body.append(a); a.click(); a.remove();
}


/* ---------- saved projects ---------- */
async function openProjects() {
  const dlg = $('#projects-dialog'); const list = $('#project-list'); const errEl = $('.form-error', dlg);
  errEl.hidden = true;
  $('.projects-where', dlg).textContent = `Frames and settings you saved on ${store.where}. Generated files are not saved: open a project and Generate again.${info?.data_temporary ? ' Note: this server has no lasting storage yet, so projects can disappear when it is updated.' : ''}`;
  const render = async () => {
    list.innerHTML = '<li class="loading"><small>Loading…</small></li>';
    let items = [];
    try { items = await store.list(); } catch (e) { errEl.textContent = e.message; errEl.hidden = false; }
    const urls = [];
    list.innerHTML = items.map((p) => {
      const src = p.thumbUrl || (p.thumbBlob ? (urls.push(URL.createObjectURL(p.thumbBlob)), urls[urls.length - 1]) : '');
      return `<li data-id="${esc(p.id)}">
        <img class="p-thumb checker" src="${esc(src)}" alt="" loading="lazy">
        <span><strong>${esc(p.name)}</strong><small>${p.frames} frame${p.frames === 1 ? '' : 's'} · ${fmtBytes(p.bytes)} · saved ${esc(new Date(p.updated * 1000).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }))}</small></span>
        <span class="p-actions"><button type="button" class="btn small primary" data-open>Open</button><button type="button" class="btn small icon-sm danger" data-del aria-label="Delete ${esc(p.name)}" title="Delete"><svg data-icon="trash" width="14" height="14" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/></svg></button></span>
      </li>`;
    }).join('');
    dlg.addEventListener('close', () => urls.forEach((u) => URL.revokeObjectURL(u)), { once: true });
  };
  list.onclick = async (e) => {
    const li = e.target.closest('li[data-id]'); if (!li) return;
    const id = li.dataset.id;
    try {
      if (e.target.closest('[data-del]')) {
        await store.remove(id);
        cards.filter((c) => c.projectId === id).forEach((c) => { c.projectId = null; c.dirty = true; c.updateSave(); });
        await render(); return;
      }
      if (e.target.closest('[data-open]')) {
        const open = cards.find((c) => c.projectId === id);
        if (open) { dlg.close(); open.el.scrollIntoView({ block: 'start' }); return; }
        e.target.closest('[data-open]').textContent = 'Opening…';
        const p = await store.load(id);
        // Reuse an untouched empty card instead of leaving it above the opened project.
        const empty = cards.length === 1 && !cards[0].frames.length && !cards[0].report ? cards[0] : null;
        const c = addCard({ name: p.name, settings: p.settings, files: p.files, projectId: p.id });
        if (empty) { cards.splice(cards.indexOf(empty), 1); empty.destroy(); }
        dlg.close();
        c.el.scrollIntoView({ block: 'start' });
      }
    } catch (err) { errEl.textContent = err.message; errEl.hidden = false; }
  };
  dlg.showModal();
  await render();
}

/** Leaving the page drops unsaved work: tell the server to delete generated files now instead of in an hour. */
const LS_DISCARD = 'janimate:discard';
function clearTemporaryFiles() {
  const ids = cards.map((c) => c.job).filter(Boolean);
  if (!ids.length) return;
  // Remember them too: if the browser drops the beacon (it may on reload), the next visit finishes the job.
  try { localStorage.setItem(LS_DISCARD, JSON.stringify(ids)); } catch { /* private mode */ }
  for (const id of ids) navigator.sendBeacon(withToken(`/api/jobs/${id}/discard`));
}
function discardLeftovers() {
  let ids = [];
  try { ids = JSON.parse(localStorage.getItem(LS_DISCARD) || '[]'); localStorage.removeItem(LS_DISCARD); } catch { /* ignore */ }
  for (const id of ids) if (/^[0-9a-f]{32}$/.test(id)) fetch(withToken(`/api/jobs/${id}/discard`), { method: 'POST' }).catch(() => {});
}

function currentTheme() {
  const root = document.documentElement;
  return root.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
}
// One button: it shows the theme you would switch to (a moon in light mode, a sun in dark mode).
function showTheme() {
  const t = currentTheme(); const b = $('#theme-toggle'); if (!b) return;
  const next = t === 'dark' ? 'light' : 'dark';
  b.dataset.current = t; b.setAttribute('aria-label', `Switch to ${next} theme`); b.title = `Switch to ${next} theme`;
}
function setTheme(t) {
  document.documentElement.dataset.theme = t;
  try { localStorage.setItem(LS_THEME, t); } catch { /* ignore */ }
  showTheme();
}

function setStatus(state, text) {
  const el = $('#server-dot'); el.dataset.state = state; $('.status-text', el).textContent = text;
}

async function init() {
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
    info = await (await fetch('/api/info')).json();
    $('#server-info').textContent = `janimate ${info.version} · ${info.max_jobs} parallel job${info.max_jobs === 1 ? '' : 's'} · uploads up to ${info.max_upload_mb} MB`;
    setStatus('ok', info.accounts ? 'Online' : info.auth_required ? 'Online · token' : 'Online');
    store = projectStore(info, api);
    $('#storage-warn').hidden = !info.data_temporary; // shown to admins only (see .is-admin in styles.css)
    // With accounts, saved projects live in the account menu; without, the folder button stays in the top bar.
    $('#open-projects').hidden = !store || !!info.accounts;
    $('#menu-projects').hidden = !store;
    cards.forEach((c) => c.updateSave());
    if (info.auth_required && !info.accounts && !getToken()) await askToken();
  } catch {
    $('#server-info').textContent = 'Server not reachable';
    setStatus('err', 'Offline');
  }
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
}

init();
