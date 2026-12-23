// Connects the buttons, inputs, drops and keys of a card to its methods.

import { withToken } from '../api.js';
import { MAX_SIDE, parseSizes, saveSettings, sizeFactor } from '../settings.js';
import { $, $$, FMT_LABEL, IMG_EXT, collator, entriesToFiles } from '../util.js';

export const Wiring = (Base) => class extends Base {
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
    $('.dup', el).onclick = () => this.list.add({ name: `${this.name}-copy`, settings: { ...this.settings, place: this.place }, frames: this.frames }, this);
    $('.remove', el).onclick = () => this.list.remove(this);
    $('.save-project', el).onclick = () => this.saveProject();
    $('.name', el).oninput = () => { this.markDirty(); this.update(); };

    $('.copy-set', el).onclick = () => this.copySettings();
    $('.paste-set', el).onclick = () => this.pasteSettings();

    // Replace frames: other pictures, same settings.
    const swap = $('.swap', el); const swapMenu = $('.swap-menu', el);
    const closeSwap = () => { swapMenu.hidden = true; swap.setAttribute('aria-expanded', 'false'); };
    swap.onclick = (e) => { e.stopPropagation(); swapMenu.hidden = !swapMenu.hidden; swap.setAttribute('aria-expanded', String(!swapMenu.hidden)); if (!swapMenu.hidden) $('button', swapMenu).focus(); };
    swapMenu.onkeydown = (e) => { if (e.key === 'Escape') { closeSwap(); swap.focus(); } };
    document.addEventListener('click', (e) => { if (!e.target.closest('.swap-wrap')) closeSwap(); });
    for (const kind of ['folder', 'files']) {
      const input = $(`.swap-${kind}-input`, el);
      $(`.swap-${kind}`, el).onclick = () => { closeSwap(); input.click(); };
      input.onchange = () => { this.replaceFrames([...input.files]); input.value = ''; };
    }
    $('.undo', el).onclick = () => this.undoFrames();
    $('.sel-start', el).onclick = () => this.setSelecting(!this.selecting);
    $('.sel-all', el).onclick = () => { this.picks = new Set(this.picks.size === this.frames.length ? [] : this.frames); this.applySelection(); };
    $('.sel-del', el).onclick = () => this.removeFrames([...this.picks]);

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
    // Files can be dropped anywhere on the frames card (the drop box hides once frames are added).
    const zone = $('.frames-block', el);
    zone.ondragover = (e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); zone.classList.add('over'); } };
    zone.ondragleave = (e) => { if (!zone.contains(e.relatedTarget)) zone.classList.remove('over'); };
    zone.ondrop = async (e) => {
      if (!e.dataTransfer.types.includes('Files')) return;
      e.preventDefault(); zone.classList.remove('over');
      const files = await entriesToFiles(e.dataTransfer.items || []);
      files.sort((a, b) => collator.compare(a.webkitRelativePath || a.name, b.webkitRelativePath || b.name));
      this.addFiles(files, false);
    };

    $('.reset-order', el).onclick = () => {
      this.frames.sort((a, b) => a.order - b.order);
      this.framesChanged();
      $('.strip .thumb', el)?.focus?.();
    };
    $('.clear', el).onclick = () => this.removeFrames(this.frames);
    // "Source: @1x" opens the choice of how dense the frames are drawn; "+" shows @4x and free sizes.
    $('.src-badge', el).onclick = (e) => { const m = $('.src-menu', el); m.hidden = !m.hidden; e.currentTarget.setAttribute('aria-expanded', String(!m.hidden)); };
    $('.add-scale', el).onclick = (e) => {
      const box = $('.more-sizes', el); box.hidden = !box.hidden; this.moreSizes = !box.hidden;
      e.currentTarget.setAttribute('aria-expanded', String(!box.hidden)); this.applySizeChips();
      if (!box.hidden) $('.size-add-input', el).focus();
    };
    // A custom scale typed here becomes a chip in the Export scales row (click the chip to take it off).
    const sizeIn = $('.size-add-input', el);
    const addCustom = () => {
      let txt = sizeIn.value.trim(); if (!txt) { this.sizeProblem(''); return; }
      if (/^\d+$/.test(txt) && this.sizeUnit !== 'x') txt = this.sizeUnit + txt; // Width or Height is picked: a bare number is pixels
      const add = parseSizes(txt); const want = this.wantedSize();
      if (!add.length) { this.sizeProblem(this.sizeUnit === 'x' ? 'Use a scale like 0.5 or 40%, or pick Width or Height for pixels.' : `Use whole pixels from 1 to ${MAX_SIDE}, e.g. 90.`); return; }
      if (add.some((t) => want && sizeFactor(t, want) > 4)) { this.sizeProblem('That is more than 4 times your frames. Pick a smaller size.'); return; }
      const f = $('.settings', el); const have = parseSizes(f.sizes.value);
      for (const t of add) if (t !== '1' && !have.includes(t)) have.push(t);
      f.sizes.value = have.join(',');
      sizeIn.value = ''; this.sizeProblem('');
      this.readForm(f.sizes);
    };
    this.sizeUnit = 'x';
    $$('[data-size-unit]', el).forEach((b) => { b.onclick = () => {
      this.sizeUnit = b.dataset.sizeUnit; this.sizeProblem('');
      $$('[data-size-unit]', el).forEach((o) => o.setAttribute('aria-pressed', String(o === b)));
      sizeIn.placeholder = { x: 'e.g. 0.5 or 40%', w: 'Width in px, e.g. 90', h: 'Height in px, e.g. 200' }[this.sizeUnit];
      sizeIn.setAttribute('aria-label', { x: 'Custom scale', w: 'Width in pixels', h: 'Height in pixels' }[this.sizeUnit]); sizeIn.focus();
    }; });
    sizeIn.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); addCustom(); } };
    sizeIn.oninput = () => this.sizeProblem('');
    sizeIn.onchange = addCustom;
    $('.size-add-btn', el).onclick = addCustom;
    $('.chips[aria-label="Export scales"]', el).addEventListener('click', (e) => {
      const c = e.target.closest('[data-custom]'); if (!c) return;
      const f = $('.settings', el);
      f.sizes.value = parseSizes(f.sizes.value).filter((t) => t !== c.dataset.custom).join(',');
      this.readForm(f.sizes);
    });
    // File size optimizer: the three words under the slider are buttons too.
    $$('[data-effort]', el).forEach((b) => { b.onclick = () => { const f = $('.settings', el); f.effort.value = b.dataset.effort; this.readForm(f.effort); }; });
    $('.cancel-job', el).onclick = () => this.cancel();
    // Formats: chosen ones show as filled chips (click to remove); "+ Add format" lists the rest.
    const fmtMenu = $('.fmt-menu', el); const addFmt = $('.add-format', el);
    const closeFmt = () => { fmtMenu.hidden = true; addFmt.setAttribute('aria-expanded', 'false'); };
    addFmt.onclick = (e) => {
      e.stopPropagation();
      if (!fmtMenu.hidden) { closeFmt(); return; }
      const off = $$('input[name=fmt]', el).filter((c) => !c.checked);
      fmtMenu.innerHTML = off.map((c) => `<button type="button" role="menuitem" data-add-fmt="${c.value}">${FMT_LABEL[c.value]}</button>`).join('');
      fmtMenu.hidden = false; addFmt.setAttribute('aria-expanded', 'true'); fmtMenu.querySelector('button')?.focus();
    };
    fmtMenu.onclick = (e) => {
      const b = e.target.closest('[data-add-fmt]'); if (!b) return;
      const c = $(`input[name=fmt][value="${b.dataset.addFmt}"]`, el); c.checked = true; c.dispatchEvent(new Event('change', { bubbles: true }));
      closeFmt(); addFmt.focus();
    };
    fmtMenu.onkeydown = (e) => { if (e.key === 'Escape') { closeFmt(); addFmt.focus(); } };
    document.addEventListener('click', (e) => { if (!e.target.closest('.add-format-wrap')) closeFmt(); });
    // The preview's FPS field and Playback FPS are one setting.
    const pvFps = $('.pv-fps', el);
    pvFps.oninput = () => { const v = Number(pvFps.value); if (!(v > 0)) return; const f = $('.settings', el); f.fps.value = pvFps.value; this.readForm(f.fps); };
    pvFps.onchange = () => this.syncPlayerControls();
    pvFps.onkeydown = (e) => { if (e.key === 'Enter') pvFps.blur(); };
    // Playback: common frame rates are one tap; Loop is Forever, Once or a number of times.
    $$('[data-fps]', el).forEach((b) => { b.onclick = () => { const f = $('.settings', el); f.fps.value = b.dataset.fps; this.readForm(f.fps); }; });
    $$('[data-loop]', el).forEach((b) => { b.onclick = () => {
      const f = $('.settings', el); const mode = b.dataset.loop;
      this.loopTimes = mode === 'count';
      this.settings.loop_count = mode === 'forever' ? 0 : mode === 'once' ? 1 : Math.max(2, this.lastRepeat || 2);
      this.applyLoop(); this.readForm(f.loop_count);
      if (this.loopTimes) { f.loop_count.focus(); f.loop_count.select(); }
    }; });
    $$('.seg-btn[data-fview]', el).forEach((b) => { b.onclick = () => { this.settings.frames_view = b.dataset.fview; saveSettings(this.settings); this.applyThumb(); }; });
    $('.link', el).onclick = () => {
      this.settings.lock_aspect = !this.settings.lock_aspect; saveSettings(this.settings);
      this.applyLock(); if (this.settings.lock_aspect) this.syncAspect('width');
    };
    // Density: "Your frames are @3x" + export chips. The main size can be off too, as long as another one is on.
    $$('[data-base]', el).forEach((btn) => {
      btn.onclick = () => {
        const st = this.settings; st.base_density = Number(btn.dataset.base);
        st.densities = (st.densities || []).filter((d) => d !== st.base_density);
        this.readForm({ name: 'base' }); this.draw(); this.applyPlace();
        $('.src-menu', el).hidden = true; $('.src-badge', el).setAttribute('aria-expanded', 'false');
      };
    });
    $$('[data-density]', el).forEach((c) => {
      c.onclick = () => {
        const st = this.settings; const d = Number(c.dataset.density);
        if (d === (st.base_density || 1)) {
          if (!st.skip_main && !this.hasExtraSizes()) { this.sizeNote = 'Keep at least one size on. Pick another one first.'; this.sizeCaption(); return; }
          st.skip_main = !st.skip_main; this.readForm({ name: 'density' }); return;
        }
        const set = new Set(st.densities || []);
        if (set.has(d)) set.delete(d); else set.add(d);
        st.densities = [...set].sort((x, y) => y - x);
        this.readForm({ name: 'density' });
      };
    });
    $('.clear-results', el).onclick = () => this.clearResults();
    // One zip with every file this card made.
    $('.download-all', el).onclick = () => {
      if (!this.job) return;
      const a = document.createElement('a');
      a.href = withToken(`/api/jobs/${this.job}/zip`); a.download = `${this.name}.zip`;
      document.body.append(a); a.click(); a.remove();
    };

    // strip: per-frame ops + desktop drag reorder (event delegation)
    const strip = $('.strip', el);
    const replaceInput = $('.replace-input', el);
    strip.onclick = (e) => {
      if (e.target.closest('.add-tile')) { fileInput.click(); return; }
      const thumb = e.target.closest('.thumb'); if (!thumb) return;
      const i = Number(thumb.dataset.i);
      const btn = e.target.closest('button[data-op]');
      // Ctrl/⌘-click or Shift-click starts a selection, as in a file manager.
      if (!btn && !this.selecting && (e.ctrlKey || e.metaKey || e.shiftKey)) {
        this.setSelecting(true);
        if (e.shiftKey && this.picked) this.pickFrame(this.player.i);
      }
      if (this.selecting) { this.pickFrame(i, e.shiftKey); return; }
      if (!btn) { this.showFrame(i); return; }
      const op = btn.dataset.op;
      if (op === 'menu') {
        const open = thumb.classList.contains('open');
        $$('.thumb.open', strip).forEach((t) => { t.classList.remove('open'); $('.kebab', t)?.setAttribute('aria-expanded', 'false'); });
        thumb.classList.toggle('open', !open); btn.setAttribute('aria-expanded', String(!open));
        // The menu opens to the left of the ⋮; on a tile near the left edge, open it to the right instead.
        const menu = $('.ops', thumb); menu.classList.remove('to-right');
        if (!open && menu.getBoundingClientRect().left < strip.getBoundingClientRect().left) menu.classList.add('to-right');
        return;
      }
      thumb.classList.remove('open');
      if (op === 'show') { this.showFrame(i); return; }
      if (op === 'replace') { replaceInput.dataset.i = i; replaceInput.click(); return; }
      if (op === 'del') this.removeFrames([this.frames[i]]);
    };
    document.addEventListener('click', (e) => { if (!e.target.closest('.thumb.open')) $$('.thumb.open', strip).forEach((t) => t.classList.remove('open')); });
    strip.onkeydown = (e) => {
      if (this.selecting) {
        const t = e.target.closest('.thumb'); const k = e.key;
        if (k === 'Escape') { this.setSelecting(false); $('.sel-start', el).focus(); }
        else if ((k === ' ' || k === 'Enter') && t) this.pickFrame(Number(t.dataset.i), e.shiftKey);
        else if ((k === 'Delete' || k === 'Backspace') && this.picks.size) this.removeFrames([...this.picks]);
        else if (k.toLowerCase() === 'a' && (e.ctrlKey || e.metaKey)) { this.picks = new Set(this.frames); this.applySelection(); }
        else return;
        e.preventDefault(); return;
      }
      if (e.key === 'Escape') $$('.thumb.open', strip).forEach((t) => { t.classList.remove('open'); $('.kebab', t)?.focus(); });
    };
    replaceInput.onchange = () => {
      const f = replaceInput.files[0]; const i = Number(replaceInput.dataset.i);
      if (f && this.frames[i]) { URL.revokeObjectURL(this.frames[i].url); this.frames[i] = { file: f, url: URL.createObjectURL(f), order: this.frames[i].order }; this.framesChanged(); }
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
      if (to === dragFrom) return;
      // Every frame away from its import place gets a mark like "3→4" (see origPlaces), so a swap shows on both frames.
      const [m] = this.frames.splice(dragFrom, 1); this.frames.splice(to, 0, m);
      this.framesChanged();
    };

    // player
    this.wirePlace();
    $('.play', el).onclick = () => this.togglePlay();
    const sf = $('.settings', el);
    $('.pv-loop', el).onclick = () => {
      const forever = !this.settings.loop_count;
      this.settings.loop_count = forever ? Math.max(1, this.lastRepeat || 1) : 0;
      this.applyLoop(); this.readForm(sf.loop_count);
      if (forever) sf.loop_count.select();
    };
    $('.scrub', el).oninput = (e) => {
      const v = Number(e.target.value);
      if (this.view.mode === 'lottie') { this.dotLottie?.pause(); this.setPlaying(false); this.dotLottie?.setFrame(v); this.counter(v, Number(e.target.max) + 1); return; }
      this.player.playing && this.togglePlay(false); this.player.i = v; this.picked = true; this.draw();
    };
    $('.zoom-in', el).onclick = () => this.stepZoom(1);
    $('.zoom-out', el).onclick = () => this.stepZoom(-1);
    $('.zoom-fit', el).onclick = () => { this.zoom = 'fit'; this.applyZoom(); };
    // Preview background: white, black, checkerboard or any colour (remembered with the card's settings).
    $$('[data-bgset]', el).forEach((btn) => { btn.onclick = () => { this.settings.preview_bg = btn.dataset.bgset; saveSettings(this.settings); this.applyBg(); }; });
    $('.bg-color', el).oninput = (e) => { this.settings.preview_bg = 'custom'; this.settings.preview_color = e.target.value; saveSettings(this.settings); this.applyBg(); };
    $('.bg-color', el).onclick = () => { if (this.settings.preview_bg !== 'custom') { this.settings.preview_bg = 'custom'; saveSettings(this.settings); this.applyBg(); } };

    // settings
    const form = $('.settings', el);
    form.addEventListener('input', (e) => this.readForm(e.target));
    form.addEventListener('change', (e) => this.readForm(e.target));
    form.onsubmit = (e) => { e.preventDefault(); this.generate(); };
  }
};
