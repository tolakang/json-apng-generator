// Service worker: caches the app shell only. API calls and outputs are never cached.
const CACHE = 'janimate-shell-v3';
const SHELL = ['./', 'index.html', 'app.js', 'accounts.js', 'projects.js', 'estimate.js', 'theme.js', 'styles.css', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/') || url.pathname === '/healthz') return;
  // Stale-while-revalidate for shell files.
  e.respondWith(caches.open(CACHE).then(async (cache) => {
    const cached = await cache.match(e.request, { ignoreSearch: true });
    const network = fetch(e.request).then((res) => { if (res.ok && SHELL.some((s) => url.pathname.endsWith(s.replace('./', '/')))) cache.put(e.request, res.clone()); return res; }).catch(() => cached);
    return cached || network;
  }));
});
