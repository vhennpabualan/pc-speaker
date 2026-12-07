const C = 'pcspk-v3';
const FILES = ['/', '/send', '/receive', '/style.css', '/lib/peerjs.min.js', '/lib/Qrcode.js',
  '/lib/qr-scanner.umd.min.js', '/lib/qr-scanner-worker.min.js', '/manifest.json', '/icon-192.png',
  '/install.js'];
self.addEventListener('install', e => { e.waitUntil(caches.open(C).then(c => c.addAll(FILES))); self.skipWaiting(); });
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x !== C).map(x => caches.delete(x)))));
  self.clients.claim();
});
// Network first, cache as fallback (so updates show up right after you redeploy)
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(fetch(e.request).then(r => {
    const copy = r.clone(); caches.open(C).then(c => c.put(e.request, copy)); return r;
  }).catch(() => caches.match(e.request)));
});
