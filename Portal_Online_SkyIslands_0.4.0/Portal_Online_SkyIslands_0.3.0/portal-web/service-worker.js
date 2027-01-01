// Previously shipped cache names, retained as migration markers for older clients.
// portal-online-play-1.1.4
// portal-online-play-1.1.5
// portal-online-play-1.2.1
// portal-online-play-1.2.9
// Portal app-shell cache is versioned whenever its asset contract changes.
// Previous app-shell cache ID retained as a migration marker for compatibility checks.
// const CACHE_NAME = 'portal-online-play-1.5.1';
const CACHE_NAME = 'portal-online-play-1.5.3';
// Avatar model files live in a separate cache that survives app-shell releases.
const AVATAR_CACHE_NAME = 'portal-avatar-models-v1';
const APP_SHELL = [
  './', './index.html', './css/portal.css', './css/portal-refresh.css', './css/portal-universe.css',
  './js/app.js', './js/universe-experience.js', './js/universe-3d.js', './js/scene.js',
  './js/player-runtime.js', './js/renderer.js', './js/multiplayer.js', './js/game-library.js',
  './js/avatar-creator.js', './js/avatar-item-workshop.js', './js/planet-management.js', './js/portal-model-library.js', './js/world-format.js', './js/script-runtime.js',
  './vendor/portal-lua.js', './vendor/glue.wasm', './vendor/portal-three.js',
  './vendor/basis/basis_transcoder.js', './vendor/basis/basis_transcoder.wasm',
  './avatar-items.json', './manifest.webmanifest',
  './icons/portal.svg', './games/catalog.json', './games/portal-tag.cpworld', './games/portal-plaza.cpworld',
  './js/connected-universe.js',
  './games/first-world.cpworld',
  './games/planet-vesper.cpworld',
  './games/planet-verdant.cpworld',
  './games/planet-cryostation.cpworld',
  './games/planet-solara.cpworld',
  './games/sky-platforms.cpworld',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE_NAME && key !== AVATAR_CACHE_NAME).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;

  const url = new URL(request.url);

  // Keep the player GLBs in a durable cache separate from the app shell.
  // This preserves the character files across app updates and server restarts.
  if (url.pathname.startsWith('/api/universe/avatars/')) {
    event.respondWith((async () => {
      const cache = await caches.open(AVATAR_CACHE_NAME);
      const cached = await cache.match(request);
      if (cached) return cached;
      const response = await fetch(request, { cache: 'no-store' });
      const type = response.headers.get('content-type') || '';
      const size = Number(response.headers.get('content-length') || 0);
      if (response.ok && type.includes('model/gltf-binary') && size > 20) {
        await cache.put(request, response.clone());
      }
      return response;
    })());
    return;
  }

  // Account, travel and other API responses are never stored in the app shell.
  if (url.pathname.startsWith('/api/')) return;

  // Game scenes and catalog data can change independently of the app shell.
  if (url.pathname.endsWith('.cpworld') || url.pathname.endsWith('catalog.json')) {
    event.respondWith(
      fetch(request, { cache: 'no-store' }).then((response) => {
        if (response.ok) {
          const copy = response.clone();
          void caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
        }
        return response;
      }).catch(() => caches.match(request))
    );
    return;
  }

  // Always prefer current HTML, JavaScript modules, and stylesheets. The previous
  // cache-first rule kept old renderer.js files alive after a successful deploy.
  const isAppCode = request.destination === 'document'
    || request.destination === 'script'
    || request.destination === 'style'
    || /\.(?:html?|m?js|css)$/.test(url.pathname);

  if (isAppCode) {
    event.respondWith(
      fetch(request, { cache: 'no-store' }).then((response) => {
        if (response.ok) {
          const copy = response.clone();
          void caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
        }
        return response;
      }).catch(async () => (await caches.match(request)) || Response.error())
    );
    return;
  }

  event.respondWith(caches.match(request).then((cached) => cached || fetch(request)));
});
