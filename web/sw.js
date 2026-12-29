/* Service worker: офлайн-оболочка приложения + кэш API-ответов на чтение */
const CACHE = 'lating-v2';
const SHELL = ['./', './index.html', './styles.css', './tablet-layout.js', './tablet.css', './vendor/openui/tablet-components.css', './app.js', './config.js', './manifest.webmanifest', './icons/icon-192.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);

  // API: сначала сеть, при сбое — кэш (только для чтения)
  if (url.pathname.startsWith('/api/')) {
    if (url.pathname.startsWith('/api/report') || url.pathname === '/api/config' || url.pathname === '/api/dates') {
      event.respondWith(
        fetch(request)
          .then((res) => {
            const copy = res.clone();
            if (res.ok) caches.open(CACHE).then((c) => c.put(request, copy));
            return res;
          })
          .catch(() => caches.match(request)),
      );
    }
    return;
  }

  // Оболочка: сначала кэш, затем сеть
  event.respondWith(
    caches.match(request).then(
      (cached) =>
        cached ||
        fetch(request)
          .then((res) => {
            if (res.ok && url.origin === location.origin) {
              const copy = res.clone();
              caches.open(CACHE).then((c) => c.put(request, copy));
            }
            return res;
          })
          .catch(() => caches.match('./index.html')),
    ),
  );
});
