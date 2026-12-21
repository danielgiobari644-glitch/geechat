/* GeeChat — firebase-messaging-sw.js
   Background push-notification service worker.
   Registered automatically when the user enables background notifications. */

importScripts('https://www.gstatic.com/firebasejs/10.14.1/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/10.14.1/firebase-messaging-compat.js');

firebase.initializeApp({
  apiKey: "AIzaSyADYoxE4PrnzpA3bebDyG1wdzbNOFa_8p0",
  authDomain: "geevox.firebaseapp.com",
  databaseURL: "https://geevox-default-rtdb.firebaseio.com",
  projectId: "geevox",
  storageBucket: "geevox.firebasestorage.app",
  messagingSenderId: "755614550046",
  appId: "1:755614550046:web:61e36ca92a92af5668c60f"
});

const messaging = firebase.messaging();

/* Messages sent by the trusted server-side function include title/body/link. */
messaging.onBackgroundMessage(payload => {
  const n = payload.notification || payload.data || {};
  const title = n.title || 'GeeChat';
  const body = n.body || 'You have a new message';
  const link = n.link || './index.html';
  self.registration.showNotification(title, {
    body,
    icon: './icon-192.png',
    badge: './icon-192.png',
    tag: payload.collapseKey || 'geechat',
    data: { link },
    vibrate: [80, 40, 80],
  });
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const link = (event.notification.data && event.notification.data.link) || './index.html';
  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
      const target = link.startsWith('chat:') ? './index.html' : link;
      for (const client of list) {
        if (client.url.includes('index.html') && 'focus' in client) {
          client.focus();
          client.postMessage({ type: 'notification-click', link });
          return;
        }
      }
      return clients.openWindow(target);
    })
  );
});
