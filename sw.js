/* GeeChat — app shell service worker.
   Caches only static application assets. Never caches conversations,
   messages or any authenticated API responses. */
const VERSION = 'geechat-v9';
const SHELL = [
  './index.html',
  './styles.css?v=8',
  './manifest.json',
  './firebase-config.js',
  './app.js?v=8',
  './firebase.js',
  './auth.js',
  './database.js',
  './chat.js',
  './groups.js',
  './friends.js',
  './media.js',
  './klipy.js',
  './notifications.js',
  './polls.js',
  './quizzes.js',
  './profile.js',
  './settings.js',
  './ui.js',
  './inter-var.woff2',
  './manrope-var.woff2',
  './icon-96.png',
  './icon-192.png',
  './icon-512.png',
  './icon-maskable-512.png',
  './apple-touch-icon.png',
  './favicon.svg',
  './favicon-32.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(VERSION).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  // Only handle same-origin GET navigation/static requests.
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;
  // Never cache Firebase Hosting internal paths ("/__/…") or anything else
  // that looks like a data/auth endpoint. The app's own firebase*.js files
  // stay in the shell cache — they are static, same-origin assets.
  if (url.pathname.startsWith('/__/') || url.pathname.startsWith('/__')) return;

  // Code (HTML/JS/CSS): NETWORK-FIRST with cache fallback. Stale-while-
  // revalidate here mixed fresh index.html with OLD cached modules on the
  // first load after a redeploy — broken boots for one reload. Offline users
  // still get the cached shell.
  const dest = event.request.destination;
  if (event.request.mode === 'navigate' || dest === 'script' || dest === 'style') {
    event.respondWith(
      // cache:'no-store' — Firebase Hosting sends max-age=3600 for plain
      // assets, which would otherwise serve an hour-old module after a fix.
      fetch(event.request, { cache: 'no-store' })
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            const key = event.request.mode === 'navigate' ? './index.html' : event.request;
            caches.open(VERSION).then((c) => c.put(key, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match(event.request.mode === 'navigate' ? './index.html' : event.request))
    );
    return;
  }

  // Other static assets (fonts, icons, manifest): stale-while-revalidate
  event.respondWith(
    caches.match(event.request).then((cached) => {
      const fetchPromise = fetch(event.request).then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(VERSION).then((c) => c.put(event.request, copy)).catch(() => {});
        }
        return res;
      }).catch(() => cached);
      return cached || fetchPromise;
    })
  );
});
