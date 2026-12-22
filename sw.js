/* GeeChat — sw.js
   Application-shell service worker: precache the app shell, serve it
   offline, and never cache private data (database and media API traffic
   always goes to the network).

   Strategy
   - navigations: network-first → cached shell fallback (offline banner shows)
   - static assets: network-first with HTTP cache bypassed (cache: 'reload') —
     a host that sends Cache-Control: max-age on .js otherwise keeps serving
     a stale module next to fresh ones: mixed bundles break Firestore paths
   - everything else (data APIs, media CDN, fonts): network only  */

const VERSION = 'geechat-v3.0.0';
const SHELL = [
  './',
  './index.html',
  './styles.css',
  './manifest.json',
  './lucide.min.js',
  './app.js', './firebase.js', './store.js', './ui.js', './emoji.js',
  './auth.js', './database.js', './chat.js', './media.js', './klipy.js',
  './groups.js', './friends.js', './notifications.js',
  './polls.js', './quizzes.js', './profile.js', './settings.js',
  './gamesdb.js', './games.js', './gameplay.js', './gameshare.js',
  './engine-ttt.js',
  './creator.js', './admin.js',
  './social.js', './daily.js', './moments.js', './home.js', './pwa.js',
  './share.js', './compose.js',
  './icon-192.png', './icon-512.png', './icon-maskable-512.png',
  './favicon.png', './apple-touch-icon.png',
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(VERSION).then(cache => cache.addAll(SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

const STATIC_RE = /\.(css|js|json|png|jpg|jpeg|svg|webp|ico|woff2?)$/i;

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  /* Only handle same-origin shell requests; leave APIs/CDNs to the network. */
  if (url.origin !== self.location.origin) return;

  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req, { cache: 'reload' })
        .then(res => {
          const copy = res.clone();
          caches.open(VERSION).then(c => c.put('./index.html', copy)).catch(() => { });
          return res;
        })
        .catch(() => caches.match('./index.html'))
    );
    return;
  }

  if (STATIC_RE.test(url.pathname)) {
    event.respondWith(
      fetch(req, { cache: 'reload' })
        .then(res => {
          const copy = res.clone();
          caches.open(VERSION).then(c => c.put(req, copy)).catch(() => { });
          return res;
        })
        .catch(() => caches.match(req))
    );
  }
});
