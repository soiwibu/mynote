// Network first, so a new version shows up as soon as the phone is online; the cache keeps the app opening offline.
const CACHE = 'mynote-v3';
const OK_HOSTS = ['https://fonts.googleapis.com', 'https://fonts.gstatic.com', 'https://cdnjs.cloudflare.com'];
self.addEventListener('install', e => { self.skipWaiting(); e.waitUntil(caches.open(CACHE).then(c => c.addAll(['./', './index.html', './manifest.webmanifest', './icon.svg']))); });
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const r = e.request; if (r.method !== 'GET') return;
  // only cache MyNote's own files, fonts and the PDF library; Google sign-in and Drive requests go straight to the network
  const o = new URL(r.url).origin;
  if (o !== self.location.origin && !OK_HOSTS.includes(o)) return;
  // our own files always ask the server whether there is a newer version (skips GitHub's 10-minute browser cache)
  const net = o === self.location.origin ? fetch(r.url, { cache:'no-cache', credentials:'same-origin', redirect: r.mode === 'navigate' ? 'manual' : 'follow' }) : fetch(r);
  e.respondWith(net.then(res => {
    if (res.ok || res.type === 'opaque') { const copy = res.clone(); caches.open(CACHE).then(c => c.put(r, copy)); }
    return res;
  }).catch(() => caches.match(r).then(m => m || (r.mode === 'navigate' ? caches.match('./index.html') : undefined))));
});
