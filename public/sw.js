// Dynamic Mall service worker: makes the site installable, loads fast on slow networks,
// and shows a friendly page when the phone is offline. Pages and carts always come fresh from the server.
const VERSION = 'dm-v1';
const STATIC = ['/public/css/style.css', '/public/js/app.js', '/public/img/icon-192.png', '/public/img/favicon.svg', '/public/img/no-image.svg', '/offline'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(STATIC)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;

  // Pages: always the network (prices, stock and carts must be current); offline page if there is no connection
  if (req.mode === 'navigate') {
    e.respondWith(fetch(req).catch(() => caches.match('/offline')));
    return;
  }
  // Styles, scripts and images: cached copy first, refreshed in the background
  if (url.pathname.startsWith('/public/') || url.pathname.startsWith('/uploads/')) {
    e.respondWith(caches.open(VERSION).then(async (cache) => {
      const cached = await cache.match(req);
      const fresh = fetch(req).then((res) => { if (res.ok) cache.put(req, res.clone()); return res; }).catch(() => cached);
      return cached || fresh;
    }));
  }
});
