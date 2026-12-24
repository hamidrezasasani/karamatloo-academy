// UI update: sync-status dashboard and non-blocking support screen.
const CACHE_NAME = "karamatloo-academy-v3.1.3";
const APP_FILES = [
  "./", "./index.html", "./style.css", "./database.js", "./app.js",
  "./manifest.json", "./icons/icon-192.png", "./icons/icon-512.png", "./icons/academy-logo.png"
];

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    const urls = APP_FILES.map(path => new URL(path, self.registration.scope).href);
    for (const url of urls) {
      const response = await fetch(url, { cache: "no-store" });
      if (!response || !response.ok) throw new Error(`Precache failed: ${url}`);
      await cache.put(url, response);
    }
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys
      .filter(key => key.startsWith("karamatloo-academy-") && key !== CACHE_NAME)
      .map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;
  const requestUrl = new URL(request.url);
  if (requestUrl.origin !== self.location.origin) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    const isAppCode = /\\.(?:js|css)$/.test(requestUrl.pathname) ||
      requestUrl.pathname.endsWith("/index.html") || request.mode === "navigate";

    // Always try the network first for the app shell and executable files.
    // This prevents a phone from running an old, broken cached app forever.
    if (isAppCode) {
      try {
        const response = await fetch(request, { cache: "no-store" });
        if (response && response.ok) {
          await cache.put(request, response.clone());
          return response;
        }
      } catch (_) {
        // Fall back to the last known cached copy while offline.
      }
    }

    const cached = await cache.match(request);
    if (cached) return cached;

    if (request.mode === "navigate") {
      const appShell = await cache.match(new URL("index.html", self.registration.scope).href)
        || await cache.match(new URL("./", self.registration.scope).href);
      if (appShell) return appShell;
    }

    try {
      const response = await fetch(request);
      if (response && response.ok) await cache.put(request, response.clone());
      return response;
    } catch (_) {
      return Response.error();
    }
  })());
});
