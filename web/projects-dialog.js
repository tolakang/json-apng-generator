// The Saved projects dialog: open or delete a project.

import { addCard } from './cards.js';
import { app, cards } from './state.js';
import { $, esc, fmtBytes } from './util.js';

export async function openProjects() {
  const dlg = $('#projects-dialog'); const list = $('#project-list'); const errEl = $('.form-error', dlg);
  errEl.hidden = true;
  $('.projects-where', dlg).textContent = `Frames and settings you saved on ${app.store.where}. Generated files are not saved: open a project and Generate again.${app.info?.data_temporary ? ' Note: this server has no lasting storage yet, so projects can disappear when it is updated.' : ''}`;
  const render = async () => {
    list.innerHTML = '<li class="loading"><small>Loading…</small></li>';
    let items = [];
    try { items = await app.store.list(); } catch (e) { errEl.textContent = e.message; errEl.hidden = false; }
    const urls = [];
    list.innerHTML = items.map((p) => {
      const src = p.thumbUrl || (p.thumbBlob ? (urls.push(URL.createObjectURL(p.thumbBlob)), urls[urls.length - 1]) : '');
      return `<li data-id="${esc(p.id)}">
        <img class="p-thumb checker" src="${esc(src)}" alt="" loading="lazy">
        <span><strong>${esc(p.name)}</strong><small>${p.frames} frame${p.frames === 1 ? '' : 's'} · ${fmtBytes(p.bytes)} · saved ${esc(new Date(p.updated * 1000).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }))}</small></span>
        <span class="p-actions"><button type="button" class="btn small primary" data-open>Open</button><button type="button" class="btn small icon-sm danger" data-del aria-label="Delete ${esc(p.name)}" title="Delete"><svg data-icon="trash" width="14" height="14" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/></svg></button></span>
      </li>`;
    }).join('');
    dlg.addEventListener('close', () => urls.forEach((u) => URL.revokeObjectURL(u)), { once: true });
  };
  list.onclick = async (e) => {
    const li = e.target.closest('li[data-id]'); if (!li) return;
    const id = li.dataset.id;
    try {
      if (e.target.closest('[data-del]')) {
        await app.store.remove(id);
        cards.filter((c) => c.projectId === id).forEach((c) => { c.projectId = null; c.dirty = true; c.updateSave(); });
        await render(); return;
      }
      if (e.target.closest('[data-open]')) {
        const open = cards.find((c) => c.projectId === id);
        if (open) { dlg.close(); open.el.scrollIntoView({ block: 'start' }); return; }
        e.target.closest('[data-open]').textContent = 'Opening…';
        const p = await app.store.load(id);
        // Reuse an untouched empty card instead of leaving it above the opened project.
        const empty = cards.length === 1 && !cards[0].frames.length && !cards[0].report ? cards[0] : null;
        const c = addCard({ name: p.name, settings: p.settings, files: p.files, projectId: p.id });
        if (empty) { cards.splice(cards.indexOf(empty), 1); empty.destroy(); }
        dlg.close();
        c.el.scrollIntoView({ block: 'start' });
      }
    } catch (err) { errEl.textContent = err.message; errEl.hidden = false; }
  };
  dlg.showModal();
  await render();
}
