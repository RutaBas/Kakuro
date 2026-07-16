/* Service worker — cache-first app shell for offline play.
 * Bump CACHE_NAME on every deploy so clients pick up new assets. */
const CACHE_NAME = "kakuro-v1";
const ASSETS = [
  ".",
  "index.html",
  "style.css",
  "manifest.json",
  "src/combos.js",
  "src/board.js",
  "src/solver.js",
  "src/puzzles.js",
  "src/app.js",
  "icons/icon-180.png",
  "icons/icon-192.png",
  "icons/icon-512.png",
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE_NAME).then((c) => c.addAll(ASSETS)));
  self.skipWaiting();
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET") return;
  e.respondWith(caches.match(e.request).then((r) => r || fetch(e.request)));
});
