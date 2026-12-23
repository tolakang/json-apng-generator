// The preview player: source frames, the light copies of big ones, play, pause and the counter.

import { $, $$ } from '../util.js';

export const Player = (Base) => class extends Base {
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

  /** Show one source frame in the preview, paused. */
  showFrame(i) {
    this.player.i = i; this.picked = true; if (this.view.tab !== 'source') this.showTab('source');
    this.togglePlay(false); this.draw();
    if (!matchMedia('(min-width: 960px)').matches) $('.preview-block', this.el)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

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
};
