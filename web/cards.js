// The list of cards on the page, and cleaning up after them when the page is left.

import { withToken } from './api.js';
import { Card } from './card/card.js';
import { cards } from './state.js';
import { $ } from './util.js';

export function addCard(init, after) {
  const c = new Card(init, { add: addCard, remove: removeCard });
  const host = $('#cards');
  if (after) { after.el.after(c.el); cards.splice(cards.indexOf(after) + 1, 0, c); } else { host.append(c.el); cards.push(c); }
  return c;
}
export function removeCard(c) {
  if (c.frames.length && !confirmRemove(c)) return;
  cards.splice(cards.indexOf(c), 1); c.destroy();
  if (!cards.length) addCard();
}
function confirmRemove(c) { return window.confirm(`Remove “${c.name}” and its ${c.frames.length} frames?`); }

/** Leaving the page drops unsaved work: tell the server to delete generated files now instead of in an hour. */
const LS_DISCARD = 'janimate:discard';
export function clearTemporaryFiles() {
  const ids = cards.map((c) => c.job).filter(Boolean);
  if (!ids.length) return;
  // Remember them too: if the browser drops the beacon (it may on reload), the next visit finishes the job.
  try { localStorage.setItem(LS_DISCARD, JSON.stringify(ids)); } catch { /* private mode */ }
  for (const id of ids) navigator.sendBeacon(withToken(`/api/jobs/${id}/discard`));
}
export function discardLeftovers() {
  let ids = [];
  try { ids = JSON.parse(localStorage.getItem(LS_DISCARD) || '[]'); localStorage.removeItem(LS_DISCARD); } catch { /* ignore */ }
  for (const id of ids) if (/^[0-9a-f]{32}$/.test(id)) fetch(withToken(`/api/jobs/${id}/discard`), { method: 'POST' }).catch(() => {});
}
