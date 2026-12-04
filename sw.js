// Offline support: serve the app shell from cache, refresh it in the background.
const CACHE = 'pa-planner-v23';
const SHELL = [
  './', 'index.html', 'css/style.css', 'js/app.js', 'js/data.js', 'js/data_wiki.js', 'js/gamedata.js', 'js/catalog.js', 'js/icons.js', 'js/gamemap.js', 'js/store.js', 'js/analyze.js', 'js/income.js', 'js/rates_base.js', 'js/swap.js', 'js/blueprint.js', 'js/recipes.js', 'js/eventships.js',
  'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
// Network-first: always the latest version when online, cached copy when offline.
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(caches.open(CACHE).then(async (cache) => {
    try {
      const res = await fetch(e.request, { cache: 'no-cache' });
      if (res.ok) cache.put(e.request, res.clone());
      return res;
    } catch {
      return (await cache.match(e.request, { ignoreSearch: true })) || (await cache.match('index.html'));
    }
  }));
});
