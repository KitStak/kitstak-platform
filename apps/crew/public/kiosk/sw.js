/*
 * KitStak Crew time clock service worker (docs/crew/SPEC.md 6.2). Scope /kiosk/. It keeps the kiosk
 * page and the app files it loads, so a reload with no network still opens the time clock. Pages:
 * network first, then the last copy. App files under /_next/static: the copy first (they never change
 * under the same name). Every /api request goes to the network untouched: punches wait in IndexedDB,
 * never in this cache.
 */
const CACHE = 'crew-kiosk-v3';

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((key) => key.startsWith('crew-kiosk-') && key !== CACHE).map((key) => caches.delete(key)));
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;

  if (request.mode === 'navigate' && url.pathname.startsWith('/kiosk/')) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE);
        try {
          const fresh = await fetch(request);
          if (fresh.ok) await cache.put(request, fresh.clone());
          return fresh;
        } catch {
          const kept = await cache.match(request);
          if (kept) return kept;
          return new Response('<!doctype html><meta charset="utf-8"><title>Time clock</title><body style="font:24px system-ui;padding:48px">No network yet. This tablet has not opened the time clock online before.</body>', { headers: { 'content-type': 'text/html; charset=utf-8' } });
        }
      })(),
    );
    return;
  }

  if (url.pathname.startsWith('/_next/static/') || /\.(?:png|svg|ico|woff2?)$/.test(url.pathname)) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE);
        const kept = await cache.match(request);
        if (kept) return kept;
        const fresh = await fetch(request);
        if (fresh.ok) await cache.put(request, fresh.clone());
        return fresh;
      })(),
    );
  }
});
