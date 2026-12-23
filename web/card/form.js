// The settings of a card: reading and writing the form, sizes and captions, copy and paste.

import { EXPORT_KEYS, MAX_SIDE, NON_PRESET, PRESETS, limitSize, parseSizes, saveSettings, sizeFactor, sizeLabel } from '../settings.js';
import { LS_COPIED, app, cards } from '../state.js';
import { $, $$ } from '../util.js';

export const Form = (Base) => class extends Base {
  copySettings() {
    app.copied = { from: this.name, settings: Object.fromEntries(EXPORT_KEYS.map((k) => [k, this.settings[k]])) };
    try { localStorage.setItem(LS_COPIED, JSON.stringify(app.copied)); } catch { /* private mode: still works in this tab */ }
    app.copied = JSON.parse(JSON.stringify(app.copied)); // a copy, so later edits here do not change it
    cards.forEach((c) => c.applyPaste()); this.flash('.copy-set', 'Copied');
  }

  pasteSettings() {
    if (!app.copied) return;
    for (const k of EXPORT_KEYS) if (k in app.copied.settings) this.settings[k] = JSON.parse(JSON.stringify(app.copied.settings[k]));
    this.loopTimes = false;
    this.flash('.paste-set', 'Pasted');
    this.writeForm(); this.readForm({ name: 'paste' }); this.draw(); this.applyPlace();
  }

  /** Paste shows only when it would change something on this card. */
  applyPaste() {
    const b = $('.paste-set', this.el); if (b.classList.contains('flash')) return;
    b.hidden = !app.copied || EXPORT_KEYS.every((k) => !(k in app.copied.settings) || JSON.stringify(app.copied.settings[k]) === JSON.stringify(this.settings[k]));
    if (app.copied) b.title = `Use the export settings copied from “${app.copied.from}”`;
  }

  /** Say on the button itself that it worked. */
  flash(sel, text) {
    const b = $(sel, this.el); const t = $('span:last-child', b); if (b.classList.contains('flash')) return;
    const was = t.textContent; b.classList.add('flash'); t.textContent = text;
    setTimeout(() => { b.classList.remove('flash'); t.textContent = was; this.applyPaste(); }, 1400);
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
      : `Export size, ${size}: soft if enlarged.`;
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
};
