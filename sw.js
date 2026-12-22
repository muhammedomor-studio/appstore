const CACHE = 'miniappstorebd-v2';
const SHELL = [
  '/appstore/',
  '/appstore/styles.css',
  '/appstore/assets/logo.png',
  '/appstore/assets/favicon.png',
  '/appstore/assets/default-og.jpg',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).catch(() => {}));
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
  if (req.url.includes('firestore') || req.url.includes('googleapis')) return;
  e.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok && req.url.includes('/appstore/assets/')) {
          const clone = res.clone();
          caches.open(CACHE).then((c) => c.put(req, clone)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(req))
  );
});
