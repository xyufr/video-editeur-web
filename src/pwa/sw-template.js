/* Video Éditeur service worker (generated at build time; see vite.config.ts).
 * - Precaches the app shell (HTML, JS, CSS, icons, manifest) for this exact build version.
 * - Fonts and the ONNX Runtime files are cached the first time they are used (same origin only).
 * - Never caches user media, projects, exports or AI models (models live in their own "vew-models-v1" cache,
 *   managed by the app, which this worker never touches).
 * - A new version waits until the user accepts the update prompt; it never reloads the page by itself. */
const VERSION = '__VERSION__';
const SHELL = `vew-shell-${VERSION}`;
const RUNTIME = 'vew-runtime-v1';
const PRECACHE = __PRECACHE__;
const RUNTIME_PREFIXES = ['/fonts/', '/ai-runtime/', '/icons/'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(SHELL).then((c) => c.addAll(PRECACHE)));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key.startsWith('vew-shell-') && key !== SHELL) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // model downloads and everything cross-origin: untouched
  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      try { return await fetch(req); } catch { return (await caches.match('/index.html', { cacheName: SHELL })) ?? Response.error(); }
    })());
    return;
  }
  if (PRECACHE.includes(url.pathname)) {
    event.respondWith(caches.match(url.pathname, { cacheName: SHELL }).then((r) => r ?? fetch(req)));
    return;
  }
  if (RUNTIME_PREFIXES.some((p) => url.pathname.startsWith(p))) {
    event.respondWith((async () => {
      const cache = await caches.open(RUNTIME);
      const hit = await cache.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok && res.type === 'basic') await cache.put(req, res.clone());
      return res;
    })());
  }
});
