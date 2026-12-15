// FrameCraft web UI. Dependency-free ES module, no build step. The vendored dotLottie player
// (web/vendor/dotlottie-web, MIT) is lazy-loaded only when a Lottie output is previewed.

const LS_SETTINGS = 'framecraft:last-settings';
const LS_TOKEN = 'framecraft:token';
const LS_THEME = 'framecraft:theme';
const DOTLOTTIE_URL = new URL('vendor/dotlottie-web/index.js', import.meta.url).href;
const DOTLOTTIE_WASM = new URL('vendor/dotlottie-web/dotlottie-player.wasm', import.meta.url).href;

const PRESETS = {
  'mobile-tiny': { quality: 55, effort: 3, max_colors: 96 },
  balanced: { quality: 80, effort: 2, max_colors: null },
  high: { quality: 92, effort: 3, max_colors: null },
  lossless: { quality: 100, effort: 3, max_colors: null },
};
const DEFAULTS = {
  preset: 'balanced', formats: ['apng', 'webp', 'dotlottie'], quality: 80, fps: 24, loop_count: 0, effort: 2,
  width: null, height: null, scale_pct: null, fit: 'contain', target_kb: null, max_colors: null, dither: 'ordered',
  lottie_image: 'auto', delta: true, dedupe: true, reverse: false, pingpong: false, flatten: false, background: '#ffffff',
  sizes: '', scale_unit: 'pct', lock_aspect: true, thumb: 'm',
};
// Fields that do not change encoding quality, so editing them keeps the chosen preset.
const NON_PRESET = ['preset', 'fmt', 'loop_count', 'fps', 'width', 'height', 'scale', 'scale_unit', 'sizes', 'fit', 'flatten', 'background', 'reverse', 'pingpong'];
const FMT_LABEL = { apng: 'APNG', webp: 'WebP', dotlottie: 'dotLottie', lottie: 'Lottie JSON' };
const IMG_EXT = /\.(png|jpe?g|gif|webp|bmp|tiff?|ico|tga|qoi|pnm|ppm|pgm|pbm|pam|svg)$/i;
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const fmtMs = (ms) => ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} s`;
/** "0.5, 25%, 2x" → [0.5, 0.25, 2]; invalid parts are dropped. */
const parseSizes = (txt) => String(txt || '').split(/[,\s]+/).map((t) => t.trim()).filter(Boolean).map((t) => {
  const pct = t.endsWith('%'); const v = parseFloat(t.replace(/[%x×@]/g, ''));
  return pct ? v / 100 : v;
}).filter((v) => Number.isFinite(v) && v > 0 && v <= 4);
const fmtBytes = (n) => n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(2)} MB`;
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let info = { max_jobs: 2, auth_required: false, max_upload_mb: 200 };
const cards = [];
let seq = 0;

/* ---------- storage ---------- */
function loadSettings() {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(LS_SETTINGS) || '{}') }; } catch { return { ...DEFAULTS }; }
}
function saveSettings(s) { try { localStorage.setItem(LS_SETTINGS, JSON.stringify(s)); } catch { /* private mode */ } }
const getToken = () => { try { return localStorage.getItem(LS_TOKEN) || ''; } catch { return ''; } };

/* ---------- API ---------- */
async function api(path, opts = {}) {
  const headers = new Headers(opts.headers || {});
  const token = getToken();
  if (token) headers.set('Authorization', `Bearer ${token}`);
  const res = await fetch(path, { ...opts, headers });
  if (res.status === 401) {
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
    this.frames = []; // {file, url}
    this.settings = { ...loadSettings(), ...(init.settings || {}) };
    this.status = 'empty';
    this.job = null;
    this.report = null;
    this.player = { i: 0, playing: false, imgs: [], last: 0, acc: 0, fpsCount: 0, fpsT: 0 };
    this.el = $('#card-tpl').content.firstElementChild.cloneNode(true);
    this.el.id = this.id;
    $('.name', this.el).value = init.name || `animation-${seq}`;
    this.wire();
    this.writeForm();
    if (init.frames) this.addFiles(init.frames.map((f) => f.file), false);
    this.update();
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
    $('.dup', el).onclick = () => addCard({ name: `${this.name}-copy`, settings: { ...this.settings }, frames: this.frames }, this);
    $('.remove', el).onclick = () => removeCard(this);
    $('.name', el).oninput = () => this.update();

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
    drop.ondragover = (e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); drop.classList.add('over'); } };
    drop.ondragleave = () => drop.classList.remove('over');
    drop.ondrop = async (e) => {
      e.preventDefault(); drop.classList.remove('over');
      const files = await entriesToFiles(e.dataTransfer.items || []);
      files.sort((a, b) => collator.compare(a.webkitRelativePath || a.name, b.webkitRelativePath || b.name));
      this.addFiles(files, false);
    };

    $('.sort', el).onclick = () => { this.frames.sort((a, b) => collator.compare(a.file.name, b.file.name)); this.framesChanged(); };
    $('.rev', el).onclick = () => { this.frames.reverse(); this.framesChanged(); };
    $('.clear', el).onclick = () => { this.frames.forEach((f) => URL.revokeObjectURL(f.url)); this.frames = []; this.framesChanged(); };
    $$('[data-loop]', el).forEach((b) => {
      b.onclick = () => {
        const f = $('.settings', el);
        this.settings.loop_count = b.dataset.loop === 'forever' ? 0 : Math.max(1, Number(f.loop_count.value) || 1);
        this.applyLoop(); this.readForm(f.loop_count);
        if (b.dataset.loop === 'count') f.loop_count.focus();
      };
    });
    $$('.seg-btn[data-thumb]', el).forEach((b) => { b.onclick = () => { this.settings.thumb = b.dataset.thumb; saveSettings(this.settings); this.applyThumb(); }; });
    $('.link', el).onclick = () => {
      this.settings.lock_aspect = !this.settings.lock_aspect; saveSettings(this.settings);
      this.applyLock(); if (this.settings.lock_aspect) this.syncAspect('width');
    };
    // Size chips toggle a multiplier in the comma list kept in the "Other sizes" text field.
    $$('.chip[data-size]', el).forEach((c) => {
      c.onclick = () => {
        const f = $('.settings', el); const v = Number(c.dataset.size);
        const list = parseSizes(f.sizes.value);
        const has = list.some((x) => Math.abs(x - v) < 0.002);
        const next = has ? list.filter((x) => Math.abs(x - v) >= 0.002) : [...list, v];
        f.sizes.value = next.sort((x, y) => y - x).map((x) => +x.toFixed(4)).join(', ');
        this.readForm(f.sizes);
      };
    });
    $('.clear-results', el).onclick = () => this.clearResults();

    // strip: per-frame ops + desktop drag reorder (event delegation)
    const strip = $('.strip', el);
    const replaceInput = $('.replace-input', el);
    strip.onclick = (e) => {
      const btn = e.target.closest('button[data-op]');
      if (!btn) return;
      const i = Number(btn.closest('.thumb').dataset.i);
      const op = btn.dataset.op;
      if (op === 'show') { this.togglePlay(false); this.showTab('source'); this.player.i = i; this.draw(); return; }
      if (op === 'del') { URL.revokeObjectURL(this.frames[i].url); this.frames.splice(i, 1); }
      else if (op === 'left' && i > 0) [this.frames[i - 1], this.frames[i]] = [this.frames[i], this.frames[i - 1]];
      else if (op === 'right' && i < this.frames.length - 1) [this.frames[i + 1], this.frames[i]] = [this.frames[i], this.frames[i + 1]];
      else if (op === 'replace') { replaceInput.dataset.i = i; replaceInput.click(); return; }
      this.framesChanged();
    };
    replaceInput.onchange = () => {
      const f = replaceInput.files[0]; const i = Number(replaceInput.dataset.i);
      if (f && this.frames[i]) { URL.revokeObjectURL(this.frames[i].url); this.frames[i] = { file: f, url: URL.createObjectURL(f) }; this.framesChanged(); }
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
      const [m] = this.frames.splice(dragFrom, 1); this.frames.splice(to, 0, m);
      this.framesChanged();
    };

    // player
    $('.play', el).onclick = () => this.togglePlay();
    $('.scrub', el).oninput = (e) => { this.player.playing && this.togglePlay(false); this.player.i = Number(e.target.value); this.draw(); };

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
    for (const k of ['quality', 'fps', 'effort', 'width', 'height', 'fit', 'target_kb', 'max_colors', 'dither', 'lottie_image', 'background', 'sizes']) {
      if (f[k]) f[k].value = s[k] ?? '';
    }
    this.applyLoop();
    f.scale_unit.value = s.scale_unit === 'x' ? 'x' : 'pct';
    f.scale.value = s.scale_pct == null ? '' : s.scale_unit === 'x' ? +(s.scale_pct / 100).toFixed(4) : s.scale_pct;
    f.scale.placeholder = s.scale_unit === 'x' ? '1' : '100';
    for (const k of ['delta', 'dedupe', 'reverse', 'pingpong', 'flatten']) f[k].checked = !!s[k];
    this.applyLock(); this.applyThumb();
    this.caption();
  }

  readForm(target) {
    const f = $('.settings', this.el); const s = this.settings;
    const num = (v) => (v === '' || v == null ? null : Number(v));
    if (target?.name === 'preset' && f.preset.value in PRESETS) {
      Object.assign(s, PRESETS[f.preset.value]);
      s.preset = f.preset.value;
      this.writeForm();
    } else if (target && !NON_PRESET.includes(target.name)) {
      s.preset = 'custom';
      f.preset.value = 'custom';
    }
    s.formats = $$('input[name=fmt]:checked', f).map((c) => c.value);
    s.quality = num(f.quality.value); s.fps = num(f.fps.value) || 24; if (!f.loop_count.hidden) s.loop_count = Math.max(1, num(f.loop_count.value) || 1);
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
    s.fit = f.fit.value; s.target_kb = num(f.target_kb.value); s.max_colors = num(f.max_colors.value); s.dither = f.dither.value;
    s.lottie_image = f.lottie_image.value; s.background = f.background.value;
    for (const k of ['delta', 'dedupe', 'reverse', 'pingpong', 'flatten']) s[k] = f[k].checked;
    this.caption();
    if (target?.name === 'flatten' || target?.name === 'background') this.draw();
    saveSettings(s);
    if (this.status === 'done') this.status = 'ready'; // results are now stale
    this.update();
    updateGlobal();
  }

  caption() {
    const q = this.settings.quality; const f = $('.settings', this.el);
    f.qout.value = q;
    $('.caption', f).textContent =
      q >= 100 ? 'Lossless: pixel-exact, biggest files.'
      : q >= 90 ? 'Near-lossless: differences are very hard to see.'
      : q >= 75 ? 'Balanced: small files, minor colour banding on gradients.'
      : q >= 50 ? 'Small: visible banding on smooth gradients and shadows.'
      : 'Tiny: strong colour reduction, best for flat art.';
    this.sizeCaption();
  }

  /** Natural size of the first frame, once it has loaded. */
  srcSize() { const im = this.player.imgs[0]; return im ? [im.naturalWidth, im.naturalHeight] : null; }

  /** Main output size as the server computes it (width/height win over scale). */
  outSize() {
    const src = this.srcSize(); const s = this.settings;
    if (!src) return null;
    const [sw, sh] = src; let w; let h;
    if (s.width && s.height) [w, h] = [s.width, s.height];
    else if (s.width) [w, h] = [s.width, Math.round(s.width * sh / sw)];
    else if (s.height) [w, h] = [Math.round(s.height * sw / sh), s.height];
    else { const k = (s.scale_pct || 100) / 100; [w, h] = [Math.round(sw * k), Math.round(sh * k)]; }
    const c = (v) => Math.min(4096, Math.max(1, v));
    return [c(w), c(h)];
  }

  applySizeChips() {
    const list = parseSizes(this.settings.sizes);
    $$('.chip[data-size]', this.el).forEach((c) => c.setAttribute('aria-pressed', String(list.some((x) => Math.abs(x - Number(c.dataset.size)) < 0.002))));
    const custom = list.filter((x) => !$$('.chip[data-size]', this.el).some((c) => Math.abs(x - Number(c.dataset.size)) < 0.002));
    if (custom.length) $('.custom-sizes', this.el).open = true;
  }

  sizeCaption() {
    this.applySizeChips();
    const el = $('.size-caption', this.el); const out = this.outSize();
    const extra = parseSizes(this.settings.sizes).filter((k) => Math.abs(k - 1) > 1e-4);
    const f = $('.settings', this.el);
    const bad = this.settings.sizes && !parseSizes(this.settings.sizes).length;
    f.sizes.setAttribute('aria-invalid', String(!!bad));
    if (!out) { el.textContent = extra.length ? `Saves ${extra.length + 1} sizes. Add frames to see the pixel sizes.` : ''; return; }
    const list = [out, ...extra.map((k) => [Math.round(out[0] * k), Math.round(out[1] * k)])];
    el.textContent = bad ? 'Use numbers like 0.5, 0.25 or 50%.'
      : `${list.length > 1 ? 'Sizes' : 'Size'}: ${list.map(([w, h]) => `${w}×${h}`).join(' · ')} px${this.srcSize() ? `  (frames are ${this.srcSize().join('×')})` : ''}`;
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
    const f = $('.settings', this.el); const forever = !this.settings.loop_count;
    $$('[data-loop]', this.el).forEach((b) => b.setAttribute('aria-pressed', String((b.dataset.loop === 'forever') === forever)));
    f.loop_count.hidden = forever;
    if (!forever) f.loop_count.value = this.settings.loop_count;
  }

  applyThumb() {
    const t = this.settings.thumb || 'm';
    $('.strip', this.el).dataset.size = t;
    $$('.seg-btn[data-thumb]', this.el).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.thumb === t)));
  }

  addFiles(files, sort = true) {
    const ok = files.filter((f) => f && (IMG_EXT.test(f.name) || f.type.startsWith('image/')));
    if (sort) ok.sort((a, b) => collator.compare(a.name, b.name));
    for (const file of ok) this.frames.push({ file, url: URL.createObjectURL(file) });
    if (this.frames.length && this.name.startsWith('animation-') && ok[0]) {
      const base = (ok[0].webkitRelativePath?.split('/')[0] || ok[0].name.replace(/[_-]?\d*\.[^.]+$/, ''))
        .replace(/[^\w-]+/g, '_').replace(/_{2,}/g, '_').replace(/^[_-]+|[_-]+$/g, '');
      if (base) $('.name', this.el).value = base.slice(0, 64);
    }
    this.framesChanged();
  }

  framesChanged() {
    this.report = null; this.job = null;
    if (this.status !== 'running' && this.status !== 'queued') this.status = this.frames.length ? 'ready' : 'empty';
    this.renderStrip();
    this.loadPlayer();
    this.renderResults();
    this.update();
    updateGlobal();
  }

  renderStrip() {
    const strip = $('.strip', this.el);
    const desktop = matchMedia('(pointer: fine)').matches;
    const n = this.frames.length;
    strip.innerHTML = this.frames.map((f, i) => `
      <li class="thumb" data-i="${i}" draggable="${desktop}">
        <button type="button" class="pic checker" data-op="show" aria-label="Show frame ${i + 1} in the preview">
          <img src="${f.url}" alt="" loading="lazy" decoding="async">
          <span class="idx">${i + 1}</span>
        </button>
        <span class="meta" title="${esc(f.file.name)}">${esc(f.file.name)}</span>
        <span class="meta dim">${f.w ? `${f.w}×${f.h}<br>` : ''}${fmtBytes(f.file.size)}</span>
        <span class="ops">
          <button type="button" class="btn tiny" data-op="left" aria-label="Move frame ${i + 1} earlier" title="Move earlier" ${i === 0 ? 'disabled' : ''}>◀</button>
          <button type="button" class="btn tiny" data-op="replace" aria-label="Replace frame ${i + 1}" title="Replace">⇄</button>
          <button type="button" class="btn tiny danger" data-op="del" aria-label="Delete frame ${i + 1}" title="Delete">✕</button>
          <button type="button" class="btn tiny" data-op="right" aria-label="Move frame ${i + 1} later" title="Move later" ${i === n - 1 ? 'disabled' : ''}>▶</button>
        </span>
      </li>`).join('');
    const total = this.frames.reduce((a, f) => a + f.file.size, 0);
    $('.count', this.el).textContent = n ? `${n} frame${n === 1 ? '' : 's'} · ${fmtBytes(total)}` : 'No frames yet';
    this.markCurrent();
  }

  markCurrent() {
    const cur = $('.thumb.current', this.el); const next = $(`.thumb[data-i="${this.player.i}"]`, this.el);
    if (cur !== next) { cur?.classList.remove('current'); next?.classList.add('current'); }
  }

  /* --- preview player (source frames) --- */
  async loadPlayer() {
    const token = (this.playerToken = Symbol('load'));
    const imgs = await Promise.all(this.frames.map((f) => new Promise((res) => {
      const im = new Image(); im.decoding = 'async'; im.onload = () => res(im); im.onerror = () => res(null); im.src = f.url;
    })));
    if (token !== this.playerToken) return;
    this.player.imgs = imgs;
    imgs.forEach((im, k) => { if (im && this.frames[k]) { this.frames[k].w = im.naturalWidth; this.frames[k].h = im.naturalHeight; } });
    const first = imgs.find(Boolean);
    $('.strip', this.el).style.setProperty('--ar', first ? `${first.naturalWidth} / ${first.naturalHeight}` : '1');
    this.renderStrip();
    if (this.settings.lock_aspect && first) {
      const f = $('.settings', this.el);
      if (f.width.value && !f.height.value) this.syncAspect('width'); else if (f.height.value && !f.width.value) this.syncAspect('height');
    }
    this.sizeCaption();
    this.player.i = Math.min(this.player.i, Math.max(0, imgs.length - 1));
    const scrub = $('.scrub', this.el);
    scrub.max = Math.max(0, imgs.length - 1);
    this.showTab('source');
    this.draw();
    if (imgs.length > 1 && !this.player.playing && !reducedMotion) this.togglePlay(true);
  }

  draw() {
    const { imgs, i } = this.player; const c = $('.canvas', this.el);
    const im = imgs[i];
    const ctx = c.getContext('2d');
    if (!im) { ctx.clearRect(0, 0, c.width, c.height); return; }
    const w = im.naturalWidth || 320; const h = im.naturalHeight || 200;
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    ctx.clearRect(0, 0, w, h);
    if (this.settings.flatten) { ctx.fillStyle = this.settings.background; ctx.fillRect(0, 0, w, h); }
    ctx.drawImage(im, 0, 0, w, h);
    $('.scrub', this.el).value = i;
    this.markCurrent();
  }

  togglePlay(force) {
    const p = this.player;
    p.playing = force ?? !p.playing;
    const btn = $('.play', this.el);
    btn.textContent = p.playing ? '❚❚' : '▶';
    btn.setAttribute('aria-label', p.playing ? 'Pause' : 'Play');
    if (!p.playing) { $('.live-fps', this.el).textContent = `${this.settings.fps || 24} fps`; return; }
    p.last = performance.now(); p.acc = 0; p.fpsCount = 0; p.fpsT = p.last;
    const step = (now) => {
      if (!p.playing || !this.el.isConnected) return;
      const fps = Math.max(0.1, this.settings.fps || 24);
      p.acc += now - p.last; p.last = now;
      const frameMs = 1000 / fps;
      if (p.acc >= frameMs && p.imgs.length) {
        const n = Math.floor(p.acc / frameMs); p.acc -= n * frameMs;
        p.i = (p.i + n) % p.imgs.length; this.draw(); p.fpsCount += n;
      }
      if (now - p.fpsT >= 1000) {
        $('.live-fps', this.el).textContent = `${(p.fpsCount * 1000 / (now - p.fpsT)).toFixed(1)} fps`;
        p.fpsCount = 0; p.fpsT = now;
      }
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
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
    const el = this.el;
    $$('.tab', el).forEach((t) => t.setAttribute('aria-selected', String(t.dataset.tab === name)));
    const canvas = $('.canvas', el); const img = $('.out-img', el); const lc = $('.lottie-canvas', el); const msg = $('.stage-msg', el);
    const controls = $('.controls', el);
    this.dotLottie?.destroy?.(); this.dotLottie = null;
    canvas.hidden = name !== 'source'; img.hidden = true; lc.hidden = true; msg.hidden = true;
    controls.hidden = name !== 'source';
    if (name === 'source') { if (!this.frames.length) { msg.hidden = false; msg.textContent = 'Add frames to preview them here.'; } return; }
    const o = this.report?.outputs.find((x) => x.name === name);
    if (!o) return;
    const url = withToken(`${o.url}`);
    if (o.format === 'apng' || o.format === 'webp') { img.src = url; img.hidden = false; return; }
    msg.hidden = false; msg.textContent = 'Loading Lottie player…';
    try {
      const { DotLottie } = await import(DOTLOTTIE_URL);
      DotLottie.setWasmUrl(DOTLOTTIE_WASM);
      const st = o.width ? o : this.report.stats;
      lc.width = st.width; lc.height = st.height; lc.style.width = `min(100%, ${st.width}px)`;
      lc.hidden = false; msg.hidden = true;
      this.dotLottie = new DotLottie({ canvas: lc, src: url, autoplay: !reducedMotion, loop: true });
      this.dotLottie.addEventListener?.('loadError', () => { msg.hidden = false; msg.textContent = 'The Lottie player could not load this file.'; });
    } catch {
      msg.textContent = 'The Lottie player could not start in this browser. Download the file to view it.';
    }
  }

  /* --- generation --- */
  buildSettings() {
    const s = this.settings;
    return {
      name: this.name, fps: s.fps, loop_count: s.loop_count, quality: s.quality, effort: s.effort, formats: s.formats,
      width: s.width, height: s.height, scale_pct: s.scale_pct, fit: s.fit, background: s.flatten ? s.background : null,
      max_colors: s.max_colors, dither: s.dither, delta: s.delta, dedupe: s.dedupe, reverse: s.reverse, pingpong: s.pingpong,
      target_kb: s.target_kb, lottie_image: s.lottie_image, sizes: parseSizes(s.sizes),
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
        const st = await (await api(`/api/jobs/${id}`)).json();
        this.status = st.status === 'done' ? 'done' : st.status === 'error' ? 'error' : st.status;
        this.setProgress(st.progress, st.stage);
        this.update();
        if (st.status === 'done') { this.report = st.report; break; }
        if (st.status === 'error') throw new Error(st.error || 'Encoding failed');
      }
    } catch (e) {
      this.status = 'error'; this.error = e.message || String(e);
    }
    progress.hidden = true;
    this.update(); this.renderResults(); this.renderTabs(); updateGlobal();
    if (this.report?.outputs?.length) this.showTab(this.report.outputs[0].name);
  }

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
    if (r) {
      const multi = this.multiSize();
      let group = '';
      for (const o of r.outputs) {
        const g = `${o.width}×${o.height}`;
        if (multi && g !== group) { group = g; parts.push(`<p class="group-head">${g} px</p>`); }
        const saved = src ? Math.round((1 - o.size / src) * 100) : 0;
        parts.push(`<div class="result">
          <span class="fname" title="${esc(o.name)}">${esc(o.name)}</span>
          <span class="sz"><span class="badge">${esc(FMT_LABEL[o.format] || o.format)}</span> ${fmtBytes(o.size)} · <span class="saved ${saved < 0 ? 'neg' : ''}">${saved >= 0 ? `${saved}% smaller` : `${-saved}% larger`}</span> · q${o.quality} · ${fmtMs(o.encode_ms)}</span>
          ${o.note ? `<span class="note">${esc(o.note)}</span>` : ''}
          <span class="btns">
            <button type="button" class="btn small" data-preview="${esc(o.name)}">Preview</button>
            <a class="btn small" href="${esc(withToken(o.url))}" download="${esc(o.name)}">Download</a>
            <button type="button" class="btn small icon-sm danger" data-delete="${esc(o.name)}" aria-label="Delete ${esc(o.name)}" title="Delete this file">✕</button>
          </span>
        </div>`);
      }
      for (const w of r.warnings) parts.push(`<p class="warn">⚠ ${esc(w)}</p>`);
      if (r.outputs.length) {
        parts.push(`<p class="sz summary">${r.stats.frames_in} frames → ${r.stats.frames_unique} unique · ${r.stats.width}×${r.stats.height} · ${fmtMs(r.stats.total_ms)} total</p>`);
      }
    }
    box.innerHTML = parts.join('');
    box.onclick = (e) => {
      const p = e.target.closest('[data-preview]'); if (p) { this.showTab(p.dataset.preview); $('.player', this.el).scrollIntoView({ block: 'nearest', behavior: reducedMotion ? 'auto' : 'smooth' }); return; }
      const d = e.target.closest('[data-delete]'); if (d) this.deleteOutput(d.dataset.delete);
    };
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
    this.job = null; this.report = null; this.error = null;
    if (this.status === 'done' || this.status === 'error') this.status = this.frames.length ? 'ready' : 'empty';
    this.renderResults(); this.renderTabs(); this.showTab('source'); this.update(); updateGlobal();
  }

  update() {
    const pill = $('.pill', this.el);
    const labels = { empty: 'Empty', ready: 'Ready', queued: 'Queued', running: 'Encoding', done: 'Done', error: 'Error' };
    pill.dataset.state = this.status; pill.textContent = labels[this.status] || this.status;
    $('.generate', this.el).disabled = !this.canGenerate();
    this.el.classList.toggle('no-frames', !this.frames.length);
    const hint = !this.frames.length ? 'Add frames above to generate.'
      : !this.settings.formats.length ? 'Pick at least one output format.' : '';
    $('.gen-hint', this.el).textContent = hint;
    this.el.setAttribute('aria-label', `Project ${this.name}`);
  }

  destroy() {
    this.player.playing = false;
    this.dotLottie?.destroy?.();
    this.frames.forEach((f) => URL.revokeObjectURL(f.url));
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
  $('#download-all').disabled = !cards.some((c) => c.report && c.job);
  $('#generate-all').disabled = !cards.some((c) => c.canGenerate() && c.status !== 'done');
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
  a.href = withToken(`/api/zip?ids=${ids.join(',')}`); a.download = 'framecraft.zip';
  document.body.append(a); a.click(); a.remove();
}

function toggleTheme() {
  const root = document.documentElement;
  const dark = root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  root.dataset.theme = dark ? 'light' : 'dark';
  try { localStorage.setItem(LS_THEME, root.dataset.theme); } catch { /* ignore */ }
}

function setStatus(state, text) {
  const el = $('#server-dot'); el.dataset.state = state; $('.status-text', el).textContent = text;
}

async function init() {
  $('#new-card').onclick = () => { const c = addCard(); c.el.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'start' }); $('.name', c.el).focus({ preventScroll: true }); };
  $('#generate-all').onclick = generateAll;
  $('#download-all').onclick = downloadAll;
  $('#theme-toggle').onclick = toggleTheme;
  addCard();
  try {
    info = await (await fetch('/api/info')).json();
    $('#server-info').textContent = `FrameCraft ${info.version} · ${info.max_jobs} parallel job${info.max_jobs === 1 ? '' : 's'} · uploads up to ${info.max_upload_mb} MB`;
    setStatus('ok', info.auth_required ? 'Online · token' : 'Online');
    if (info.auth_required && !getToken()) await askToken();
  } catch {
    $('#server-info').textContent = 'Server not reachable';
    setStatus('err', 'Offline');
  }
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
}

init();
