// Offline cache of the web app (code only). Games, saves and the private library live in OPFS and
// IndexedDB, which this worker never touches; it only manages Cache Storage entries named 3ds-web-*.
//
// Updates: a new version is precached by `install` and then WAITS. The page shows "更新があります" and
// sends {type:'skip-waiting'} only after it has flushed saves and checked that no tab is playing
// (see gaemboy3ds-update.js). Asset URLs carry ?v=<build>, and the previous version's cache is kept,
// so a page or emulator still running the old version keeps receiving its own files.
const VERSION = '__BUILD_VERSION__';
const CACHE = `3ds-web-${VERSION}`;
const META = '3ds-web-meta';
const base = new URL('./', self.location.href);
const PRIVATE = /^\/(?:library|auth)(?:[/.]|$)/i;
// RPG Maker MZ games unpacked on this device (gaemboy3ds-rpgmz.js): rpgmz/<id>/<path> is answered
// from the cache gb3ds-rpgmz-<id> only, never from the network (no Cloudflare requests while playing).
const RPGMZ = /^rpgmz\/([0-9a-f]{16})\/(.+)$/;

// Must match entryKey() in gaemboy3ds-rpgmz.js: case-insensitive, NFC, one encoding per segment.
function rpgmzKey(rest) {
  return rest.split('/').map((s) => {
    let text = s;
    try { text = decodeURIComponent(s); } catch { /* keep as is */ }
    return encodeURIComponent(text.normalize('NFC').toLowerCase());
  }).join('/');
}

async function rpgmzResponse(id, rest) {
  const key = new URL(`rpgmz/${id}/${rpgmzKey(rest)}`, base);
  let hit;
  try { hit = await caches.match(key, { cacheName: `gb3ds-rpgmz-${id}` }); } catch { hit = undefined; }
  if (hit) return hit;
  return new Response(rest.toLowerCase() === 'index.html'
    ? '<!doctype html><meta charset="utf-8"><p style="color:#ccc;font:16px sans-serif">このゲームは端末内に準備されていません。ホームから起動し直してください。</p>'
    : 'Not found', {
    status: 404,
    headers: { 'Content-Type': rest.toLowerCase() === 'index.html' ? 'text/html; charset=utf-8' : 'text/plain; charset=utf-8',
      'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Resource-Policy': 'same-origin' },
  });
}

function isolated(response) {
  const headers = new Headers(response.headers);
  headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
  headers.set('Cross-Origin-Resource-Policy', 'same-origin');
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

// clientId -> cache name, so that requests without ?v= (worker scripts, audio worklets) made by a
// page or worker of an older version are answered from that version's cache. Persisted because the
// browser may stop and restart this worker at any time.
let clientMap = null;
async function loadClientMap() {
  if (clientMap) return clientMap;
  try {
    const res = await (await caches.open(META)).match(new URL('__clients', base));
    clientMap = res ? new Map(Object.entries(await res.json())) : new Map();
  } catch { clientMap = new Map(); }
  return clientMap;
}
async function saveClientMap() {
  const live = new Set((await self.clients.matchAll({ includeUncontrolled: true, type: 'all' })).map((c) => c.id));
  if (clientMap.size > 32) for (const id of [...clientMap.keys()]) if (!live.has(id)) clientMap.delete(id);
  await (await caches.open(META)).put(new URL('__clients', base), new Response(JSON.stringify(Object.fromEntries(clientMap))));
}

self.addEventListener('install', (event) => event.waitUntil((async () => {
  const manifest = await fetch(new URL('offline-assets.json', base), { cache: 'no-store' });
  if (!manifest.ok) throw new Error('Offline manifest unavailable');
  const paths = await manifest.json();
  const cache = await caches.open(CACHE);
  try {
    for (const path of paths) {
      const url = new URL(path, base);
      if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname) || PRIVATE.test(url.pathname)) {
        throw new Error('Invalid offline asset');
      }
      const response = await fetch(url, { cache: 'reload' });
      if (!response.ok) throw new Error(`Offline asset failed: ${path}`);
      await cache.put(url, isolated(response));
    }
  } catch (error) { await caches.delete(CACHE); throw error; }
  // No skipWaiting here: the page decides when switching is safe.
})()));

self.addEventListener('message', (event) => {
  const reply = (msg) => (event.ports?.[0] || event.source)?.postMessage(msg);
  if (event.data?.type === 'skip-waiting') {
    event.waitUntil(self.skipWaiting().then(() => reply({ type: 'skipping', version: VERSION })));
  } else if (event.data?.type === 'version') {
    reply({ type: 'version', version: VERSION });
  }
});

self.addEventListener('activate', (event) => event.waitUntil((async () => {
  const meta = await caches.open(META);
  const pointer = new URL('__active', base);
  const previous = await (await meta.match(pointer))?.text();
  const map = await loadClientMap();
  // Pages already open were loaded by the previous version: keep serving them its files.
  if (previous && previous !== CACHE) {
    for (const client of await self.clients.matchAll({ includeUncontrolled: true, type: 'all' })) {
      if (!map.has(client.id)) map.set(client.id, previous);
    }
  }
  await meta.put(pointer, new Response(CACHE));
  // Keep this version and the one before it; older caches cannot be in use by a supported page.
  for (const key of await caches.keys()) {
    if (key.startsWith('3ds-web-') && key !== CACHE && key !== META && key !== previous) await caches.delete(key);
  }
  await saveClientMap();
  await self.clients.claim();
})()));

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  const game = url.origin === base.origin && url.pathname.startsWith(base.pathname) &&
    RPGMZ.exec(url.pathname.slice(base.pathname.length));
  if (game && (event.request.method === 'GET' || event.request.method === 'HEAD')) {
    event.respondWith(rpgmzResponse(game[1], game[2]));
    return;
  }
  if (event.request.method !== 'GET' || url.origin !== base.origin || url.pathname.includes('/api/') ||
      PRIVATE.test(url.pathname.slice(base.pathname.length - 1))) return; // private data: network only
  event.respondWith((async () => {
    const map = await loadClientMap();
    const v = url.searchParams.get('v');
    let name = CACHE;
    if (event.request.mode !== 'navigate') {
      if (v && v !== VERSION && (await caches.has(`3ds-web-${v}`))) name = `3ds-web-${v}`;
      else if (!v && map.has(event.clientId)) name = map.get(event.clientId);
    }
    if (event.resultingClientId && map.get(event.resultingClientId) !== name) {
      map.set(event.resultingClientId, name);
      event.waitUntil(saveClientMap().catch(() => {}));
    }
    const target = event.request.mode === 'navigate' && url.pathname === base.pathname ? new URL('index.html', base) : url;
    let cached = await (await caches.open(name)).match(target, { ignoreSearch: true });
    if (!cached && name !== CACHE) cached = await (await caches.open(CACHE)).match(target, { ignoreSearch: true });
    return cached || fetch(event.request);
  })());
});
