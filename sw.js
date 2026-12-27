const CACHE = 'miniappstorebd-v13';
const ASSETS = [
  '/appstore/assets/logo.png',
  '/appstore/assets/favicon.png',
  '/appstore/assets/default-og.jpg',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)).catch(() => {}));
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
  );
  self.clients.claim();
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || !req.url.startsWith(self.location.origin)) return;
  // Never intercept navigations, JS modules, CSS, or config JSON — always load fresh
  if (req.mode === 'navigate' || req.url.endsWith('.js') || req.url.endsWith('.json') || req.url.endsWith('.css')) return;
  if (!req.url.includes('/appstore/assets/')) return;
  e.respondWith(
    caches.match(req).then((hit) => hit || fetch(req).then((res) => {
      if (res.ok) {
        const clone = res.clone();
        caches.open(CACHE).then((c) => c.put(req, clone)).catch(() => {});
      }
      return res;
    }))
  );
});
