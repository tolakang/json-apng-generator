// File size estimate, only when asked: a quick, rough one made in this browser by ../estimate.js.

import { $, esc, fmtBytes } from '../util.js';

// Consecutive frames looked at for the size estimate (see estimate.js).
const ESTIMATE_SAMPLE = 4;

export const Estimate = (Base) => class extends Base {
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
};
