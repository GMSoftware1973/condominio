// Service worker: caché del shell, "Compartir" (share target) y notificaciones push.
const CACHE = 'condo-v3';
const SHELL = ['/', '/index.html', '/styles.css', '/app.js', '/calc.js', '/informe.js', '/iconos.js', '/config.js', '/manifest.webmanifest', '/icon-192.png', '/icon-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).catch(() => {}));
  self.skipWaiting();
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== CACHE && k !== 'share-target') await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', e => {
  const req = e.request;
  const url = new URL(req.url);

  // Archivo recibido desde el menú "Compartir" de otra app (Android)
  if (req.method === 'POST' && url.origin === location.origin && url.pathname === '/share') {
    e.respondWith((async () => {
      try {
        const fd = await req.formData();
        const f = fd.get('file');
        if (f && f.size) {
          const c = await caches.open('share-target');
          await c.put('/shared-file', new Response(f, {
            headers: { 'content-type': f.type || 'application/octet-stream', 'x-file-name': encodeURIComponent(f.name || 'comprobante') }
          }));
        }
      } catch (err) {}
      return Response.redirect(new URL('/?share=1#/subir', location.origin).href, 303);
    })());
    return;
  }

  if (req.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/.netlify/')) return;

  // Red primero, caché como respaldo
  e.respondWith(
    fetch(req).then(res => {
      if (res.ok) { const copia = res.clone(); caches.open(CACHE).then(c => c.put(req, copia)); }
      return res;
    }).catch(() => caches.match(req).then(r => r || caches.match('/index.html')))
  );
});

// Push (mensajes data-only enviados desde la función de Netlify)
self.addEventListener('push', e => {
  let j = {};
  try { j = e.data ? e.data.json() : {}; } catch (err) { j = { data: { title: 'Condominio', body: e.data && e.data.text() } }; }
  const d = j.data || j.notification || j;
  e.waitUntil(self.registration.showNotification(d.title || 'Condominio', {
    body: d.body || '',
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    tag: d.tag || undefined,
    data: { url: d.url || '/' }
  }));
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || '/', location.origin).href;
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) {
      if (new URL(w.url).origin === location.origin) {
        await w.focus();
        w.postMessage({ type: 'nav', url });
        return;
      }
    }
    await self.clients.openWindow(url);
  })());
});
