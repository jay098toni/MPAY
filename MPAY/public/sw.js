const cacheVersion = 'mpay-offline-v1';
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(cacheVersion).then((cache) => cache.add('/offline.html')),
  );
});
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter(
              (key) => key.startsWith('mpay-offline-') && key !== cacheVersion,
            )
            .map((key) => caches.delete(key)),
        ),
      ),
  );
});
self.addEventListener('fetch', (event) => {
  if (
    event.request.mode === 'navigate' &&
    event.request.method === 'GET' &&
    !new URL(event.request.url).pathname.startsWith('/api/')
  ) {
    event.respondWith(
      fetch(event.request).catch(() => caches.match('/offline.html')),
    );
  }
});
