// Service worker: keeps the app shell for when there is no connection. API calls and outputs are never cached.
const CACHE = 'janimate-shell-v4';
const SHELL = ['./', 'index.html', 'app.js', 'accounts.js', 'brand.js', 'projects.js', 'estimate.js', 'theme.js', 'styles.css', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/') || url.pathname === '/healthz') return;
  // The network comes first, so an update shows at once; the kept copy is only for when there is no connection.
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const res = await fetch(e.request);
      if (res.ok && SHELL.some((s) => url.pathname.endsWith(s.replace('./', '/')))) e.waitUntil(cache.put(e.request, res.clone()));
      return res;
    } catch (err) {
      const kept = await cache.match(e.request, { ignoreSearch: true });
      if (kept) return kept;
      throw err;
    }
  })());
});
