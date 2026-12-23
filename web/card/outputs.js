// The preview tabs: the source frames, or a finished file (APNG and WebP decoded, Lottie played).

import { withToken } from '../api.js';
import { $, $$, FMT_LABEL, esc, reducedMotion } from '../util.js';

// The vendored dotLottie player (MIT) is loaded only when a Lottie file is previewed.
const DOTLOTTIE_URL = new URL('../vendor/dotlottie-web/index.js', import.meta.url).href;
const DOTLOTTIE_WASM = new URL('../vendor/dotlottie-web/dotlottie-player.wasm', import.meta.url).href;

export const Outputs = (Base) => class extends Base {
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
};
