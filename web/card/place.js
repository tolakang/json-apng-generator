// Move, scale & rotate: drag inside to move, corners to scale, the round handle to rotate; used by the export.

import { isIdentityPlace, limitSize, normPlace } from '../settings.js';
import { $ } from '../util.js';

export const Place = (Base) => class extends Base {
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
};
