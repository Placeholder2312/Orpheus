const SHELL_CACHE = 'orpheus-shell-v14';
// Filled in by the build (vite.config.ts).
const PRECACHE = [];
const CORE = ['/', '/index.html', '/manifest.webmanifest', '/icons/icon-192.png', '/icons/icon-512.png'];

// A missing file is answered with the app's page and status 200. Saved under a script's name, that
// page leaves the app stuck on its logo for good, so it is never saved or used.
const isFile = (response) => response.ok && !(response.headers.get('Content-Type') || '').includes('text/html');

// A page that came through a redirect cannot be shown to a browser as a page, so copy it without the redirect.
async function plain(response) {
  if (!response.redirected) return response;
  return new Response(await response.blob(), { status: 200, headers: response.headers });
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL_CACHE);
      // The page is fetched fresh and saved without its redirect, so it can be shown as a page later.
      const page = await fetch('/', { cache: 'reload' });
      if (!page.ok) throw new Error('page');
      await cache.put('/index.html', await plain(page));
      await cache.addAll(CORE.filter((path) => path !== '/' && path !== '/index.html'));
      // All or nothing: a half-saved app would fail offline, so a failed install is tried again later.
      await Promise.all(
        PRECACHE.map(async (path) => {
          const response = await fetch(path, { cache: 'reload' });
          if (!isFile(response)) throw new Error(path);
          await cache.put(path, response);
        }),
      );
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
  // Open from the phone straight away. A new version saves its own page together with its own files
  // when it installs, so the two always match.
  const cache = await caches.open(SHELL_CACHE);
  const saved = await cache.match('/index.html');
  if (saved) return plain(saved);
  // Nothing saved yet: a plain load, no timeout, so a slow first visit still finishes.
  const response = await fetch(request);
  if (response.ok) await cache.put('/index.html', await plain(response.clone()));
  return response;
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname === '/version.json') return;
  // The AI runtime is about 22 MB and only needed once; leave it to the browser's own cache.
  if (url.pathname.endsWith('.wasm') || url.pathname.startsWith('/models/')) return;

  if (request.mode === 'navigate') {
    event.respondWith(handleNavigation(request));
    return;
  }

  event.respondWith(
    (async () => {
      const cache = await caches.open(SHELL_CACHE);
      // Fonts and module scripts are asked for with an Origin header; the saved copy still fits.
      const cached = await cache.match(request, { ignoreVary: true });
      const file = url.pathname.startsWith('/assets/');
      if (cached && (!file || isFile(cached))) return cached;
      try {
        const response = await fetch(request);
        if (file ? isFile(response) : response.ok) await cache.put(request, response.clone());
        return file && !isFile(response) ? Response.error() : response;
      } catch {
        // Never answer a script or style request with the HTML page: that breaks the app instead of failing cleanly.
        return Response.error();
      }
    })(),
  );
});
