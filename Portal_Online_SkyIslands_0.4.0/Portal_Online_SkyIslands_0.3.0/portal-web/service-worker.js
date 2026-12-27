// Previous cache keys retained for migration compatibility checks.
 // portal-online-play-1.1.4
 // portal-online-play-1.1.5
// portal-online-play-1.2.1
const CACHE_NAME = 'portal-online-play-1.2.8';
const APP_SHELL = [
  './', './index.html', './css/portal.css', './css/portal-refresh.css', './css/portal-universe.css', './js/app.js', './js/universe-experience.js', './js/scene.js',
  './js/player-runtime.js', './js/renderer.js', './js/multiplayer.js', './js/game-library.js', './js/avatar-creator.js', './js/avatar-item-workshop.js', './js/studio.js', './js/script-runtime.js', './vendor/portal-lua.js', './vendor/glue.wasm', './avatar-items.json', './manifest.webmanifest', './icons/portal.svg', './games/catalog.json', './games/portal-tag.cpworld', './games/portal-plaza.cpworld'
];
self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  const url = new URL(request.url);
  if (url.pathname.endsWith('.cpworld') || url.pathname.endsWith('catalog.json')) {
    event.respondWith(fetch(request).then((response) => {
      if (response.ok) { const copy = response.clone(); caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)); }
      return response;
    }).catch(() => caches.match(request)));
    return;
  }
  event.respondWith(caches.match(request).then((cached) => cached || fetch(request)));
});
