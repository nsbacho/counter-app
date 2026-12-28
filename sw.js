// Service worker: keeps the app working with no connection or a poor one.
//
// Strategy: network first, so an online phone gets the latest release, but if
// the network has not answered within WAIT the saved copy is used instead. After
// one slow answer the next requests use the saved copy straight away, so the
// page and its scripts come from the same place and the waits do not add up.
//
// The saved copy is written only at install, all files together, so it is
// always one complete release. Requests revalidate with the server instead of
// trusting the browser's HTTP cache, which could mix an old script with a new page.
//
// Bump VERSION with every release, or phones keep the old saved copy.
const VERSION = 'v0.4.0';
const CACHE = `rep-counter-${VERSION}`;
const WAIT = 2500;
const FILES = [
  './', './index.html', './manifest.webmanifest', './css/app.css',
  './js/app.js', './js/db.js', './js/store.js', './js/stats.js', './js/dates.js', './js/charts.js',
  './icons/icon.svg', './icons/icon-192.png', './icons/icon-512.png', './icons/apple-touch-icon.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE)
      // cache: 'reload' skips the HTTP cache so the precache is never a stale mix
      .then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('rep-counter-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

let slowUntil = 0;

async function respond(req) {
  const saved = await caches.open(CACHE)
    .then((c) => c.match(req.mode === 'navigate' ? './index.html' : req, { ignoreSearch: true }))
    .catch(() => undefined);
  if (saved && Date.now() < slowUntil) return saved;
  const network = fetch(req, { cache: 'no-cache' });
  if (!saved) return network;
  let timer;
  const giveUp = new Promise((res) => {
    timer = setTimeout(() => { slowUntil = Date.now() + 10_000; res(saved); }, WAIT);
  });
  return Promise.race([network.catch(() => saved), giveUp]).finally(() => clearTimeout(timer));
}

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(respond(e.request));
});
