const CACHE = '3ds-web-__BUILD_VERSION__';
const base = new URL('./', self.location.href);
function isolated(response) {
  const headers = new Headers(response.headers);
  headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
  headers.set('Cross-Origin-Resource-Policy', 'same-origin');
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
self.addEventListener('install', event => event.waitUntil((async () => {
  const manifest = await fetch(new URL('offline-assets.json', base), { cache: 'no-store' });
  if (!manifest.ok) throw new Error('Offline manifest unavailable');
  const paths = await manifest.json();
  const cache = await caches.open(CACHE);
  try {
    for (const path of paths) {
      const url = new URL(path, base);
      if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) throw new Error('Invalid offline asset');
      const response = await fetch(url, { cache: 'reload' });
      if (!response.ok) throw new Error(`Offline asset failed: ${path}`);
      await cache.put(url, isolated(response));
    }
  } catch (error) { await caches.delete(CACHE); throw error; }
})()));
self.addEventListener('activate', event => event.waitUntil((async () => {
  for (const key of await caches.keys()) if (key.startsWith('3ds-web-') && key !== CACHE) await caches.delete(key);
  await self.clients.claim();
})()));
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== base.origin || url.pathname.includes('/api/')) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const target = event.request.mode === 'navigate' && url.pathname === base.pathname ? new URL('index.html', base) : url;
    const cached = await cache.match(target, { ignoreSearch: true });
    return cached || fetch(event.request);
  })());
});
