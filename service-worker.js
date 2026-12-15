/* Karamatloo Academy PWA service worker. Experimental safe-update build. */
const CACHE_PREFIX = "karamatloo-academy-";
const CACHE_NAME = `${CACHE_PREFIX}2.52.0-safe3-logo1`;
const APP_FILES = [
  "./", "./index.html", "./style.css", "./database.js", "./app.js",
  "./manifest.json", "./icons/icon-192.png", "./icons/icon-512.png", "./icons/academy-logo.png"
];

self.addEventListener("message", event => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

self.addEventListener("install", event => {
  // Installation succeeds only when every required app file is cached.
  // Do not skip waiting: an update must not replace a running app mid-session.
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await cache.addAll(APP_FILES);
  })());
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    // Keep the newest previous cache as a fallback/rollback safety net.
    const names = (await caches.keys())
      .filter(name => name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME)
      .sort()
      .reverse();
    await Promise.all(names.slice(1).map(name => caches.delete(name)));
  })());
});

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith((async () => {
    const currentCache = await caches.open(CACHE_NAME);
    const cached = await currentCache.match(request);
    if (cached) return cached;

    try {
      const response = await fetch(request);
      // Never cache errors, opaque responses, or non-successful responses.
      if (response && response.ok && response.type === "basic") {
        await currentCache.put(request, response.clone());
      }
      return response;
    } catch (error) {
      // Only document navigations may fall back to the cached app shell.
      if (request.mode === "navigate") {
        const shell = await currentCache.match("./index.html");
        if (shell) return shell;
        const oldNames = (await caches.keys())
          .filter(name => name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME)
          .sort()
          .reverse();
        for (const name of oldNames) {
          const oldCache = await caches.open(name);
          const oldShell = await oldCache.match("./index.html");
          if (oldShell) return oldShell;
        }
      }
      // JavaScript/CSS/API requests must fail visibly rather than receive HTML.
      throw error;
    }
  })());
});
