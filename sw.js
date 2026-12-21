const CACHE_NAME = 'idcrent-shell-v29';
const ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './css/styles.css?v=29',
  './js/db.js',
  './js/bsdate.js',
  './js/properties.js',
  './js/tenants.js',
  './js/collect.js',
  './js/utilities.js',
  './js/finance.js',
  './js/reports.js',
  './js/backup.js',
  './js/app.js',
  'https://cdn.jsdelivr.net/npm/dexie@4.0.8/dist/dexie.min.js',
  'https://cdn.jsdelivr.net/npm/qrcodejs@1.0.0/qrcode.min.js',
  'https://cdn.jsdelivr.net/npm/@remotemerge/nepali-date-converter@1.2.7/+esm'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  // Network-first for app files so updates appear immediately when online;
  // falls back to cache seamlessly when offline.
  if (event.request.url.startsWith(self.location.origin)) {
    event.respondWith(
      fetch(event.request)
        .then((res) => {
          if (res && res.ok) {
            const clone = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
          }
          return res;
        })
        .catch(() => caches.match(event.request))
    );
    return;
  }

  // Cache-first for external CDN libraries (Dexie, QRCode, BS Date Converter)
  event.respondWith(
    caches.match(event.request).then((cached) => cached || fetch(event.request))
  );
});