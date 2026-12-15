// Saved projects: a card's frames + settings, kept so they can be reopened later.
// On a server with JANIMATE_DATA_DIR they are stored on the server, per person (GET/POST/DELETE /api/projects).
// Otherwise (desktop app, simple self-host) they are stored in this browser with IndexedDB.
// Generated files are never saved: they are temporary and the server deletes them an hour after they are made.

// Kept from the app's old name (FrameCraft) so projects saved in this browser before the rename still open.
const DB = 'framecraft';
const STORE = 'projects';

function idb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function tx(mode, fn) {
  const db = await idb();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode); const store = t.objectStore(STORE);
    let out; Promise.resolve(fn(store)).then((v) => { out = v; });
    t.oncomplete = () => { db.close(); resolve(out); };
    t.onerror = () => { db.close(); reject(t.error); };
  });
}
const reqP = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
const newId = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');

const local = {
  where: 'this browser',
  async list() {
    const all = await tx('readonly', (s) => reqP(s.getAll()));
    return all.map((p) => ({ id: p.id, name: p.name, frames: p.frames.length, bytes: p.bytes, updated: p.updated, created: p.created, thumbBlob: p.frames[0]?.blob }))
      .sort((a, b) => b.updated - a.updated);
  },
  async save({ id, name, settings, files }) {
    const now = Math.floor(Date.now() / 1000);
    const prev = id ? await tx('readonly', (s) => reqP(s.get(id))) : null;
    const p = {
      id: prev?.id || newId(), name, settings, created: prev?.created || now, updated: now,
      frames: files.map((f) => ({ name: f.name, type: f.type, blob: f })), bytes: files.reduce((a, f) => a + f.size, 0),
    };
    await tx('readwrite', (s) => reqP(s.put(p)));
    return { id: p.id, name: p.name };
  },
  async load(id) {
    const p = await tx('readonly', (s) => reqP(s.get(id)));
    if (!p) throw new Error('This project is no longer saved.');
    return { id: p.id, name: p.name, settings: p.settings, files: p.frames.map((f) => new File([f.blob], f.name, { type: f.type })) };
  },
  async remove(id) { await tx('readwrite', (s) => reqP(s.delete(id))); },
};

function server(api) {
  return {
    where: 'the server',
    async list() {
      const { projects } = await (await api('/api/projects')).json();
      return projects.map((p) => ({ ...p, thumbUrl: p.thumb }));
    },
    async save({ id, name, settings, files }) {
      const fd = new FormData();
      fd.append('project', JSON.stringify({ name, settings }));
      for (const f of files) fd.append('frames', f, f.name);
      const p = await (await api(id ? `/api/projects/${id}` : '/api/projects', { method: 'POST', body: fd })).json();
      return { id: p.id, name: p.name };
    },
    async load(id) {
      const p = await (await api(`/api/projects/${id}`)).json();
      const files = await Promise.all(p.frames.map(async (f, n) => {
        const blob = await (await api(`/api/projects/${id}/frames/${n}`)).blob();
        return new File([blob], f.name, { type: blob.type });
      }));
      return { id: p.id, name: p.name, settings: p.settings, files };
    },
    async remove(id) { await api(`/api/projects/${id}`, { method: 'DELETE' }); },
  };
}

/** Pick where projects live: the server when it offers storage, else this browser. */
export function projectStore(info, api) {
  if (info?.projects) return server(api);
  if ('indexedDB' in window) return local;
  return null;
}
