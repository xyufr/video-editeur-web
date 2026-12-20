/* Video Éditeur service worker (generated at build time; see vite.config.ts).
 * - Precaches the app shell (HTML, JS, CSS, icons, manifest) for this exact build version.
 * - Fonts and the ONNX Runtime files are cached the first time they are used (same origin only).
 * - Never caches user media, projects, exports or AI model weights (Whisper/OPUS-MT live in their own
 *   "vew-models-v1" cache and SMaLL-100 chunks in OPFS/IndexedDB, both managed by the app, never touched here).
 * - The self-hosted models' runtime files (Transformers.js / translator modules, ONNX Runtime .mjs/.wasm, versioned
 *   manifests) are cached on first use so transcription and translation work offline; model chunks under
 *   /models/ (*.partNNN, 740 MB in all) are never cached here. /models/catalog.json is network-first.
 * - A new version waits until the user accepts the update prompt; it never reloads the page by itself. */
const VERSION = '__VERSION__';
const SHELL = `vew-shell-${VERSION}`;
const RUNTIME = 'vew-runtime-v1';
const PRECACHE = __PRECACHE__;
const RUNTIME_PREFIXES = ['/fonts/', '/ai-runtime/', '/icons/', '/models/'];
// Model chunks (hundreds of MB) live in OPFS/IndexedDB, managed by the app: never in this cache.
const NEVER_CACHE = /^\/models\/.*\.part\d+$/;
// Revalidated metadata: the catalog lists the current releases and must never be served stale.
const NETWORK_FIRST = ['/models/catalog.json', '/version.json'];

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
      try { return await fetch(req); } catch {
        // Cloudflare answers /index.html with a redirect to / (html_handling), and a redirected response cannot
        // answer a navigation: use / and rebuild the response if it was redirected.
        const hit = (await caches.match('/', { cacheName: SHELL })) ?? (await caches.match('/index.html', { cacheName: SHELL }));
        if (!hit) return Response.error();
        return hit.redirected ? new Response(await hit.blob(), { status: 200, headers: hit.headers }) : hit;
      }
    })());
    return;
  }
  if (NETWORK_FIRST.includes(url.pathname)) {
    event.respondWith((async () => {
      const cache = await caches.open(RUNTIME);
      try {
        const res = await fetch(req, { cache: 'no-cache' });
        if (res.ok && res.type === 'basic' && /json/.test(res.headers.get('content-type') ?? '')) await cache.put(url.pathname, res.clone());
        return res;
      } catch {
        return (await cache.match(url.pathname)) ?? Response.error();
      }
    })());
    return;
  }
  if (PRECACHE.includes(url.pathname)) {
    event.respondWith(caches.match(url.pathname, { cacheName: SHELL }).then(async (r) => (!r ? fetch(req) : r.redirected ? new Response(await r.blob(), { status: 200, headers: r.headers }) : r)));
    return;
  }
  if (RUNTIME_PREFIXES.some((p) => url.pathname.startsWith(p)) && !NEVER_CACHE.test(url.pathname)) {
    event.respondWith((async () => {
      const cache = await caches.open(RUNTIME);
      // ignoreVary: the same file is requested by fetch() (no Origin header) and by module imports (with one).
      const hit = await cache.match(req, { ignoreVary: true });
      if (hit) return hit;
      const res = await fetch(req);
      // Never store an SPA fallback page under a model or runtime path.
      if (res.ok && res.type === 'basic' && !(url.pathname.startsWith('/models/') && /text\/html/.test(res.headers.get('content-type') ?? '') && !url.pathname.endsWith('.html') && !url.pathname.endsWith('/'))) await cache.put(req, res.clone());
      return res;
    })());
  }
});
