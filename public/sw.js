const SHELL_CACHE = 'orpheus-shell-v11';
// Filled in by the build (vite.config.ts).
const PRECACHE = [];
const CORE = ['/', '/index.html', '/manifest.webmanifest', '/icons/icon-192.png', '/icons/icon-512.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL_CACHE);
      await cache.addAll(CORE);
      // All or nothing: a half-saved app would fail offline, so a failed install is tried again later.
      await cache.addAll(PRECACHE);
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.startsWith('orpheus-shell-') && key !== SHELL_CACHE)
          .map((key) => caches.delete(key)),
      );
      // Drop files of earlier versions.
      if (PRECACHE.length) {
        const cache = await caches.open(SHELL_CACHE);
        for (const request of await cache.keys()) {
          const path = new URL(request.url).pathname;
          if (path.startsWith('/assets/') && !PRECACHE.includes(path)) await cache.delete(request);
        }
      }
      await self.clients.claim();
    })(),
  );
});

async function handleNavigation(request) {
  try {
    // A dead connection can hang instead of failing, so give up quickly and use the saved page.
    const response = await fetch(request, { signal: AbortSignal.timeout(3000) });
    if (response.ok) {
      const cache = await caches.open(SHELL_CACHE);
      await cache.put('/index.html', response.clone());
    }
    return response;
  } catch {
    const cache = await caches.open(SHELL_CACHE);
    return (await cache.match('/index.html')) || (await cache.match('/')) || Response.error();
  }
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname === '/version.json') return;
  // The AI runtime is about 22 MB and only needed once; leave it to the browser's own cache.
  if (url.pathname.endsWith('.wasm')) return;

  if (request.mode === 'navigate') {
    event.respondWith(handleNavigation(request));
    return;
  }

  event.respondWith(
    (async () => {
      const cache = await caches.open(SHELL_CACHE);
      // Fonts and module scripts are asked for with an Origin header; the saved copy still fits.
      const cached = await cache.match(request, { ignoreVary: true });
      if (cached) return cached;
      try {
        const response = await fetch(request);
        if (response.ok) await cache.put(request, response.clone());
        return response;
      } catch {
        // Never answer a script or style request with the HTML page: that breaks the app instead of failing cleanly.
        return Response.error();
      }
    })(),
  );
});
