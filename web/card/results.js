// Export: sending the frames, progress, the finished files and when they expire.

import { api, withToken } from '../api.js';
import { parseSizes } from '../settings.js';
import { app } from '../state.js';
import { $, $$, FMT_LABEL, esc, fmtBytes, fmtMs, reducedMotion } from '../util.js';

export const Results = (Base) => class extends Base {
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
    if (app.info.max_upload_mb && total > app.info.max_upload_mb * 1048576) {
      this.showError(`These frames are ${fmtBytes(total)}; this server accepts up to ${app.info.max_upload_mb} MB per card. Remove frames or split them across cards.`);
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
        if (this.cancelled) {
          // Cancelled while still uploading: the server only got its job number now, so stop it here.
          api(`/api/jobs/${id}`, { method: 'DELETE' }).catch(() => {}); if (this.job === id) this.job = null;
          throw new Error('cancelled');
        }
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
    this.update(); this.renderResults(); this.renderTabs();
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
            const sum = groups.get(g);
            parts.push(`<details class="file-list" data-group="${g}"${open ? ' open' : ''}><summary class="group-head"><span>${g} px</span><span class="group-meta">${sum.n} file${sum.n === 1 ? '' : 's'} · ${fmtBytes(sum.bytes)}</span></summary>`);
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
      this.error = null; this.renderResults(); this.renderTabs(); this.showTab('source'); this.update();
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
  }

  async clearResults() {
    if (this.job) api(`/api/jobs/${this.job}`, { method: 'DELETE' }).catch(() => {});
    this.job = null; this.report = null; this.error = null; this.decoded.clear(); this.groupOpen = null;
    if (this.status === 'done' || this.status === 'error') this.status = this.frames.length ? 'ready' : 'empty';
    this.renderResults(); this.renderTabs(); this.showTab('source'); this.update();
  }
};
