// Zoom of the preview.

import { $ } from '../util.js';

export const Zoom = (Base) => class extends Base {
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
};
