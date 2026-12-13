// App-shell cache only. Business data (Supabase) is NEVER cached: stale sales figures would mislead the owner.
const SHELL = 'gpos-owner-shell-v1';
self.addEventListener('install', (e) => { e.waitUntil(caches.open(SHELL).then((c) => c.addAll(['/', '/manifest.webmanifest', '/icon.svg'])).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== SHELL).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;       // let API calls go straight to the network
  e.respondWith(fetch(e.request).then((r) => { if (r.ok) { const copy = r.clone(); void caches.open(SHELL).then((c) => c.put(e.request, copy)); } return r; }).catch(() => caches.match(e.request).then((m) => m ?? caches.match('/'))));
});
self.addEventListener('push', (e) => {
  let data = { title: 'GroceryPOS', body: '' };
  try { data = { ...data, ...e.data.json() }; } catch { /* plain text push */ }
  e.waitUntil(self.registration.showNotification(data.title, { body: data.body, icon: '/icon.svg', dir: 'rtl', lang: 'ar' }));
});
