// Small helpers used all over the page.

export const FMT_LABEL = { apng: 'APNG', webp: 'WebP', dotlottie: 'dotLottie', lottie: 'Lottie JSON' };
export const IMG_EXT = /\.(png|jpe?g|gif|webp|bmp|tiff?|ico|tga|qoi|pnm|ppm|pgm|pbm|pam|svg)$/i;
export const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
export const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
export const fmtMs = (ms) => ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} s`;
export const fmtBytes = (n) => n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(2)} MB`;
export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export async function entriesToFiles(items) {
  const out = [];
  const walk = async (entry, prefix = '') => {
    if (!entry) return;
    if (entry.isFile) {
      const f = await new Promise((res, rej) => entry.file(res, rej));
      if (IMG_EXT.test(f.name)) out.push(f);
    } else if (entry.isDirectory) {
      const reader = entry.createReader();
      let batch;
      do {
        batch = await new Promise((res, rej) => reader.readEntries(res, rej));
        for (const e of batch) await walk(e, `${prefix}${entry.name}/`);
      } while (batch.length);
    }
  };
  const entries = [...items].map((i) => (i.webkitGetAsEntry ? i.webkitGetAsEntry() : null));
  if (entries.some(Boolean)) {
    for (const e of entries) await walk(e);
    return out;
  }
  return [...items].map((i) => i.getAsFile()).filter((f) => f && IMG_EXT.test(f.name));
}
