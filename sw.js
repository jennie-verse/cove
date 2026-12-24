const CACHE = 'cove-v1-2026.12.23-audit2';
const CORE = [
  './',
  './index.html',
  './reader-host.html',
  './manifest.webmanifest',
  './assets/app.css?v=1',
  './assets/fonts/lexend-400.woff2',
  './assets/fonts/lexend-700.woff2',
  './vendor/purify.min.js',
  './icons/icon-180.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './src/app.js?v=1',
  './src/store.js',
  './src/url.js',
  './src/ui.js',
  './src/library.js',
  './src/folders.js',
  './src/item.js',
  './src/intake.js',
  './src/backup.js',
  './src/settings.js',
  './src/version.js',
  './src/import.js',
  './src/extract.js',
  './src/reader.js',
  './src/reader-frame.js',
  './src/reader-host.css',
  './src/annotation.js',
  './src/retention.js',
  './src/sync.js',
  './src/journal.js',
  './src/activity-session.js',
  './src/external-read.js',
];
// Canonical shared deployment, one level above every app (see
// docs/README-KO.md) — published separately, so a missing entry must not
// block the install. Cove works without them; only sync and Journal need them.
const OPTIONAL = [
  '../shared/v2/sync.js',
  '../shared/v2/journal.js',
];
self.addEventListener('install', (e) =>
  e.waitUntil(
    (async () => {
      const c = await caches.open(CACHE);
      // { cache: 'reload' } bypasses the browser's own HTTP cache — without
      // it, a recently-visited asset can still be HTTP-cache-fresh and get
      // copied straight into the new versioned CACHE unchanged, silently
      // defeating a CACHE bump.
      const store = async (u) => {
        const r = await fetch(new Request(u, { cache: 'reload' }));
        if (!r.ok) throw new Error(`${u}: ${r.status}`);
        await c.put(u, r);
      };
      // A missing file fails the install: the previous version keeps running.
      await Promise.all(CORE.map(store));
      await Promise.all(OPTIONAL.map((u) => store(u).catch(() => {})));
      await self.skipWaiting();
    })(),
  ),
);
// Every app of this site shares one origin and one Cache Storage, so only
// Cove's own older caches may be removed.
self.addEventListener('activate', (e) =>
  e.waitUntil(
    (async () => {
      const old = (await caches.keys()).filter((k) => k.startsWith('cove-') && k !== CACHE);
      await Promise.all(old.map((k) => caches.delete(k)));
      await self.clients.claim();
    })(),
  ),
);
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  if (url.origin !== location.origin) return;
  const root = new URL('./', location.href).pathname;
  const isShell = url.pathname === root || url.pathname === `${root}index.html`;
  e.respondWith(
    (async () => {
      const c = await caches.open(CACHE);
      const cached = await c.match(isShell ? './index.html' : e.request);
      if (cached) return cached;
      try {
        const res = await fetch(e.request);
        // Never an error page, and never an address with a query (?add= links).
        if (res.ok && !url.search) e.waitUntil(c.put(e.request, res.clone()).catch(() => {}));
        return res;
      } catch {
        // The app shell only stands in for a page, never for a script or a style.
        return (e.request.mode === 'navigate' && (await c.match('./index.html'))) || Response.error();
      }
    })(),
  );
});
