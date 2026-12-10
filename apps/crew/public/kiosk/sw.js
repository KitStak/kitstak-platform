/*
 * KitStak Crew time clock service worker (docs/crew/SPEC.md 6.2). Scope /kiosk/. It keeps the kiosk
 * page and the app files it loads, so a reload with no network still opens the time clock. Pages:
 * network first, then the last copy. App files under /_next/static: the copy first (they never change
 * under the same name). Every /api request goes to the network untouched: punches wait in IndexedDB,
 * never in this cache.
 *
 * Precache on first use: the first visit loads the page and its files before this worker controls
 * the tab, so none of them pass through the fetch handler. Once the worker is ready the kiosk posts
 * {type: 'precache', urls: [page, ...same origin app files it loaded]} and the worker stores them,
 * so a tablet that opened the link online only once still opens it offline.
 */
const CACHE = 'crew-kiosk-v4';
const MAX_PRECACHE = 200;

function isAppFile(url) {
  return url.pathname.startsWith('/_next/static/') || /\.(?:png|svg|ico|woff2?)$/.test(url.pathname);
}

/** Keeps the kiosk page (fetched fresh, with cookies) and the same origin app files it loaded. */
async function precache(urls) {
  const cache = await caches.open(CACHE);
  const seen = new Set();
  const jobs = [];
  for (const raw of urls.slice(0, MAX_PRECACHE)) {
    let url;
    try {
      url = new URL(raw, self.location.origin);
    } catch {
      continue;
    }
    if (url.origin !== self.location.origin) continue;
    url.hash = '';
    const key = url.href;
    if (seen.has(key)) continue;
    seen.add(key);
    if (url.pathname.startsWith('/kiosk/') && !url.pathname.startsWith('/kiosk/sw.js')) {
      jobs.push(
        (async () => {
          const fresh = await fetch(new Request(key, { credentials: 'same-origin', cache: 'reload' }));
          if (fresh.ok && (fresh.headers.get('content-type') ?? '').includes('text/html'))
            await cache.put(key, fresh);
        })(),
      );
    } else if (isAppFile(url)) {
      jobs.push(
        (async () => {
          if (await cache.match(key)) return;
          const fresh = await fetch(new Request(key, { credentials: 'same-origin' }));
          if (fresh.ok) await cache.put(key, fresh);
        })(),
      );
    }
  }
  const results = await Promise.allSettled(jobs);
  return results.filter((result) => result.status === 'fulfilled').length;
}

self.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || data.type !== 'precache' || !Array.isArray(data.urls)) return;
  const urls = data.urls.filter((value) => typeof value === 'string');
  const reply = event.ports && event.ports[0];
  event.waitUntil(
    precache(urls).then(
      (stored) => reply && reply.postMessage({ type: 'precached', stored }),
      () => reply && reply.postMessage({ type: 'precached', stored: 0 }),
    ),
  );
});

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys.filter((key) => key.startsWith('crew-kiosk-') && key !== CACHE).map((key) => caches.delete(key)),
      );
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
          const kept = await cache.match(request, { ignoreVary: true, ignoreSearch: false });
          if (kept) return kept;
          return new Response(
            '<!doctype html><meta charset="utf-8"><title>Time clock</title><body style="font:24px system-ui;padding:48px">No network yet. This tablet has not opened the time clock online before.</body>',
            { headers: { 'content-type': 'text/html; charset=utf-8' } },
          );
        }
      })(),
    );
    return;
  }

  if (isAppFile(url)) {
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
