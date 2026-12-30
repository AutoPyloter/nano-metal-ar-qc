const CACHE_VERSION = 'nano-metal-ar-qc-v1';
const APP_SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './nano-metal-logo.png',
  './wasm/occt-worker.js',
  './wasm/occt-import-js.js',
  './wasm/occt-import-js.wasm',
  './wasm/web-ifc.wasm',
  './vendor/aruco/cv.js',
  './vendor/aruco/aruco.js',
  './vendor/aruco/svd.js',
  './vendor/aruco/posit1.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_VERSION)
      .then((cache) =>
        Promise.allSettled(
          APP_SHELL.map((url) => cache.add(new Request(url, { cache: 'reload' })).catch(() => {}))
        )
      )
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (
    url.pathname.includes('/wasm/') ||
    url.pathname.includes('/vendor/') ||
    url.pathname.includes('/assets/')
  ) {
    event.respondWith(
      caches.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req).then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_VERSION).then((c) => c.put(req, copy));
          }
          return res;
        });
      })
    );
    return;
  }

  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE_VERSION).then((c) => c.put(req, copy));
        }
        return res;
      })
      .catch(() =>
        caches.match(req).then((cached) => cached || (req.mode === 'navigate' ? caches.match('./index.html') : new Response('Offline', { status: 503 })))
      )
  );
});
