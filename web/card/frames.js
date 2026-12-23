// The frames of a card: adding, replacing, selecting, deleting, undo and the strip of thumbnails.

import { api } from '../api.js';
import { $, $$, IMG_EXT, collator, esc, fmtBytes } from '../util.js';

export const Frames = (Base) => class extends Base {
  applyThumb() {
    const v = this.settings.frames_view === 'list' ? 'list' : 'grid';
    $('.strip', this.el).dataset.view = v;
    $$('.seg-btn[data-fview]', this.el).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.fview === v)));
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
    this.estimateState();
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
    const line = $('.pv-frame-info', this.el); if (!line) return;
    line.hidden = !picked;
    if (picked) line.textContent = `Frame ${i + 1} of ${this.frames.length} · ${f.file.name}${f.w ? ` · ${f.w}×${f.h}` : ''} · ${fmtBytes(f.file.size)}`;
  }
};
