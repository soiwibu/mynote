// Network first, so a new version shows up as soon as the phone is online; the cache keeps the app opening offline.
const CACHE = 'mynote-v3';
const OK_HOSTS = ['https://fonts.googleapis.com', 'https://fonts.gstatic.com'];
self.addEventListener('install', e => { self.skipWaiting(); e.waitUntil(caches.open(CACHE).then(c => c.addAll(['./', './index.html', './manifest.webmanifest', './icon.svg']))); });
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const r = e.request; if (r.method !== 'GET') return;
  // only cache MyNote's own files and fonts; Google sign-in and Drive requests go straight to the network
  const o = new URL(r.url).origin;
  if (o !== self.location.origin && !OK_HOSTS.includes(o)) return;
  // our own files always ask the server whether there is a newer version (skips GitHub's 10-minute browser cache)
  const net = o === self.location.origin ? fetch(r.url, { cache:'no-cache', credentials:'same-origin', redirect: r.mode === 'navigate' ? 'manual' : 'follow' }) : fetch(r);
  const fresh = net.then(res => {
    if (res.ok || res.type === 'opaque') { const copy = res.clone(); caches.open(CACHE).then(c => c.put(r, copy)); }
    return res;
  });
  const cached = () => caches.match(r).then(m => m || (r.mode === 'navigate' ? caches.match('./index.html') : undefined));
  // the big reader libraries (lib/: pdf.js, pdf-lib, Word/zip readers) open straight from the saved copy when there is one, so a PDF
  // opens without waiting on the network; the check for a newer copy still runs in the background and is used next time
  if (o === self.location.origin && new URL(r.url).pathname.includes('/lib/')) {
    e.waitUntil(fresh.catch(() => {}));
    e.respondWith(caches.match(r).then(m => m || fresh));
    return;
  }
  // on a slow or flaky connection, don't keep the app waiting: after 2.5 s open the saved copy (the new one still lands in
  // the cache and shows next time). With a normal connection the newest version still opens right away, as before.
  const slow = new Promise(res => setTimeout(res, 2500)).then(() => cached().then(m => m || fresh));
  e.waitUntil(fresh.then(() => new Promise(r => setTimeout(r, 300))).catch(() => {}));
  e.respondWith(Promise.race([fresh.catch(() => cached().then(m => m || Promise.reject(new Error('offline')))), slow]));
});
