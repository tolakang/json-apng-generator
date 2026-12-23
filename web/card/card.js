// One animation card. Each file in this folder adds the methods for one job; this one creates, saves and removes the card.

import { api } from '../api.js';
import { Estimate } from './estimate.js';
import { Form } from './form.js';
import { Frames } from './frames.js';
import { Outputs } from './outputs.js';
import { Place } from './place.js';
import { Player } from './player.js';
import { Results } from './results.js';
import { Wiring } from './wire.js';
import { Zoom } from './zoom.js';
import { loadSettings, normPlace } from '../settings.js';
import { app } from '../state.js';
import { $ } from '../util.js';

let seq = 0;

/** Every part extends the one before it, so all of them share one `this`. */
const Parts = [Form, Frames, Estimate, Player, Place, Zoom, Outputs, Results, Wiring].reduce((Base, part) => part(Base), class {});

export class Card extends Parts {
  /** `list` adds and removes cards on the page (see ../cards.js). */
  constructor(init = {}, list) {
    super();
    this.list = list;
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
    b.hidden = !app.store;
    const saved = !!this.projectId && !this.dirty;
    b.classList.toggle('saved', saved);
    $('.save-label', b).textContent = saved ? 'Saved' : this.projectId ? 'Save changes' : 'Save';
    b.disabled = !this.frames.length || this.saving;
    b.setAttribute('aria-label', saved ? 'Saved' : 'Save project');
  }

  async saveProject() {
    if (!app.store || !this.frames.length) return;
    this.saving = true; this.updateSave();
    const b = $('.save-project', this.el); $('.save-label', b).textContent = 'Saving…';
    try {
      const { settings } = this;
      const out = await app.store.save({ id: this.projectId, name: this.name, settings: { ...settings, place: this.place, import_order: this.frames.map((f) => f.order) }, files: this.frames.map((f) => f.file) });
      this.projectId = out.id; this.dirty = false;
    } catch (e) { this.showError(`Could not save: ${e.message}`); }
    this.saving = false; this.updateSave();
  }

  get name() { return $('.name', this.el).value.trim() || 'animation'; }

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
    this.player.playing = false; this.cancelled = true;
    this.dotLottie?.destroy?.(); this.estRun?.worker?.terminate();
    this.dropUndo(); this.frames.forEach((f) => URL.revokeObjectURL(f.url));
    if (this.job) api(`/api/jobs/${this.job}`, { method: 'DELETE' }).catch(() => {});
    this.el.remove();
  }
}
