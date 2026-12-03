// The /sw.js response prefixes the local store, sync code and complete app document.
const CACHE = 'moya-fishing-shell-20261203-v38';
const INSTALL_ASSETS = [
  '/assets/icon.svg', '/assets/icon-192.png', '/assets/icon-512.png', '/assets/apple-touch-icon.png',
  '/assets/manifest.webmanifest',
];
const MAP = [
  '/assets/vendor/leaflet/leaflet.js', '/assets/vendor/leaflet/leaflet.css',
  '/assets/places.js', '/assets/places.css', '/assets/offline-areas.js', '/assets/offline-map-controls.js', '/assets/offline-map.geojson',
];
const OPTIONAL = [...INSTALL_ASSETS, ...MAP];

async function cacheOptionalFiles(cache) {
  const controller = new AbortController();
  let timeout;
  const deadline = new Promise(resolve => {
    timeout = setTimeout(() => {
      controller.abort();
      resolve();
    }, 8000);
  });
  const downloads = OPTIONAL.map(async path => {
    try {
      const file = new Request(path, {cache: 'reload', signal: controller.signal});
      await cache.add(file);
    } catch { /* Each missing map file can be retried independently when opened. */ }
  });
  try {
    await Promise.race([Promise.all(downloads), deadline]);
  } finally {
    clearTimeout(timeout);
  }
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    await caches.open(CACHE).then(cacheOptionalFiles).catch(() => {});
    await self.skipWaiting();
  })());
});
self.addEventListener('activate', event => {
  event.waitUntil(self.clients.claim().then(async () => {
    const keys = await caches.keys();
    const previous = keys.filter(key => key.startsWith('moya-fishing-shell-') && key !== CACHE);
    await Promise.all(previous.map(key => caches.delete(key)));
  }).catch(() => {}));
});
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname === '/') {
    // Serve the diary directly from the installed worker, even if Cache Storage is unavailable.
    event.respondWith(new Response(APP_SHELL, {headers: APP_SHELL_HEADERS}));
    return;
  }
  if (event.request.mode === 'navigate' || !OPTIONAL.includes(url.pathname)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE).catch(() => null);
    const cached = await cache?.match(url.pathname, {ignoreVary: true}).catch(() => null);
    if (cached) return cached;
    const response = await fetch(event.request);
    if (response.ok && cache) await cache.put(url.pathname, response.clone()).catch(() => {});
    return response;
  })());
});
self.addEventListener('sync', event => { if (event.tag === 'fishing-diary') event.waitUntil(FishingSync.run()); });
self.addEventListener('message', event => {
  const type = event.data?.type;
  if (type === 'SYNC') event.waitUntil(FishingSync.run().catch(() => {}));
  const port = event.ports[0];
  if (!port || (type !== 'OFFLINE_STATUS' && type !== 'OFFLINE_CHECK')) return;
  event.waitUntil((async () => {
    const paths = await caches.open(CACHE).then(cache => cache.keys()).catch(() => []);
    const cached = new Set(paths.map(request => new URL(request.url).pathname));
    const diary = Boolean(APP_SHELL);
    const maps = MAP.every(path => cached.has(path));
    port.postMessage(type === 'OFFLINE_STATUS' ? diary : {build: CACHE.split('-').pop(), diary, maps});
  })());
});
