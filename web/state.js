// What the parts of the page share. Values that get replaced live on `app`, because an import can't be reassigned.

export const LS_COPIED = 'janimate:copied-settings';

export const app = {
  info: { max_jobs: 2, auth_required: false, max_upload_mb: 200 },
  store: null, // saved projects (server or this browser), set in boot()
  /** Export settings copied from a card: { from, settings }. Kept in this browser, so other tabs can paste them too. */
  copied: null,
};
/** The cards on the page, top to bottom. */
export const cards = [];

export function readCopied() {
  try {
    const c = JSON.parse(localStorage.getItem(LS_COPIED));
    app.copied = c?.settings && Array.isArray(c.settings.formats) ? c : null;
  } catch { app.copied = null; }
}
readCopied();
