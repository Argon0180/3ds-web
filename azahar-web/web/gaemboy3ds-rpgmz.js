// RPG Maker MZ games in the private library (kind "rpgmz", made by scripts/make-rpgmz-package.py).
//
// The downloaded archive (OPFS, like a 3DS game) is unpacked once into its own Cache Storage cache,
// one entry per game file. offline-sw.js answers rpgmz/<id>/<path> from that cache only (never from
// the network), so the game runs offline and costs no Cloudflare requests. Paths are matched
// case-insensitively, like on Windows where these games are made. Saves are the game's own
// (localforage, keys "rmmzsave.<gameId>.<name>"), separate from the 3DS saves.
export const MAGIC = 'RPGMZPK1';
export const CACHE_PREFIX = 'gb3ds-rpgmz-';
export const ID_RE = /^[0-9a-f]{16}$/;

export const cacheName = (id) => `${CACHE_PREFIX}${id}`;

// Same rule as rpgmzKey() in offline-sw.js (checked by tests/rpgmz.test.mjs).
export function entryKey(path) {
  return String(path).split('/').map((s) => encodeURIComponent(s.normalize('NFC').toLowerCase())).join('/');
}
export const entryUrl = (base, id, path) => new URL(`rpgmz/${id}/${entryKey(path)}`, base).href;
// Marker written last: outside rpgmz/<id>/, so the service worker never serves it to the game.
export const readyUrl = (base, id) => new URL(`rpgmz-ready/${id}`, base).href;

const TYPES = {
  html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8', json: 'application/json; charset=utf-8', txt: 'text/plain; charset=utf-8',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
  ogg: 'audio/ogg', m4a: 'audio/mp4', mp3: 'audio/mpeg', wav: 'audio/wav',
  webm: 'video/webm', mp4: 'video/mp4', wasm: 'application/wasm',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf',
};
export function contentType(path) {
  const ext = String(path).toLowerCase().split('.').pop();
  return TYPES[ext] || 'application/octet-stream';
}

export function headersFor(path, size) {
  return {
    'Content-Type': contentType(path),
    'Content-Length': String(size),
    'Cross-Origin-Embedder-Policy': 'require-corp',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'X-Content-Type-Options': 'nosniff',
  };
}

// blob: the archive (a File from OPFS). Returns { header, dataStart }.
export async function readHeader(blob) {
  const head = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
  if (head.length < 12 || new TextDecoder().decode(head.subarray(0, 8)) !== MAGIC) throw new Error('RPGツクールMZのパッケージではありません。');
  const length = new DataView(head.buffer).getUint32(8, true);
  if (length <= 2 || 12 + length > blob.size) throw new Error('パッケージの見出しが壊れています。');
  const header = JSON.parse(new TextDecoder().decode(await blob.slice(12, 12 + length).arrayBuffer()));
  if (header?.version !== 1 || !Array.isArray(header.files)) throw new Error('対応していないパッケージです。');
  const dataStart = 12 + length;
  let end = 0;
  for (const f of header.files) {
    if (!Array.isArray(f) || typeof f[0] !== 'string' || !Number.isSafeInteger(f[1]) || !Number.isSafeInteger(f[2]) ||
        f[1] < 0 || f[2] < 0 || f[0].startsWith('/') || f[0].split('/').some((s) => !s || s === '.' || s === '..')) {
      throw new Error('パッケージの目録が壊れています。');
    }
    end = Math.max(end, f[1] + f[2]);
  }
  if (dataStart + end !== blob.size) throw new Error('パッケージの大きさが目録と一致しません。');
  if (!header.files.some((f) => f[0].toLowerCase() === 'index.html')) throw new Error('index.html がありません。');
  return { header, dataStart };
}

// Unpacks every file into a fresh cache; the ready marker is written only after the last file.
export async function unpack({ blob, cachesApi = caches, base, id, sha256 = '', onProgress = () => {}, parallel = 8 }) {
  const { header, dataStart } = await readHeader(blob);
  const name = cacheName(id);
  await cachesApi.delete(name);
  const cache = await cachesApi.open(name);
  const files = header.files;
  let next = 0;
  let done = 0;
  async function lane() {
    while (next < files.length) {
      const [path, offset, size] = files[next++];
      const body = blob.slice(dataStart + offset, dataStart + offset + size);
      await cache.put(entryUrl(base, id, path), new Response(body, { headers: headersFor(path, size) }));
      if (++done % 50 === 0 || done === files.length) onProgress(done, files.length);
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, parallel) }, lane));
  const ready = { id, sha256, title: header.title || '', gameId: header.gameId ?? null, files: files.length, at: Date.now() };
  await cache.put(readyUrl(base, id), new Response(JSON.stringify(ready), { headers: { 'Content-Type': 'application/json' } }));
  return ready;
}

export async function readyInfo(id, { cachesApi = caches, base } = {}) {
  if (!ID_RE.test(id)) return null;
  try {
    const res = await cachesApi.match(readyUrl(base, id), { cacheName: cacheName(id) });
    return res ? await res.json() : null;
  } catch { return null; }
}

export async function removeCaches({ cachesApi = caches, id = null } = {}) {
  for (const key of await cachesApi.keys()) {
    if (key.startsWith(CACHE_PREFIX) && (id === null || key === cacheName(id))) await cachesApi.delete(key);
  }
}

// ---------------------------------------------------------------- PC save import (.rmmzsave)
// NW.js writes the deflated "binary string" as UTF-8 text and reads it back the same way, and the
// browser build keeps exactly that string in localforage; so the file text is the stored value.
export function saveNameOf(fileName) {
  const m = /^(file(?:0|[1-9]\d{0,2})|global|config)\.rmmzsave$/i.exec(String(fileName).split(/[\\/]/).pop());
  return m ? m[1].toLowerCase() : null;
}

// win: the game's window (same origin iframe) after $dataSystem is loaded. files: [{name, text}].
// Existing browser saves are never overwritten: such slots are skipped. Returns a report.
export async function importSaves(win, files) {
  const SM = win.StorageManager;
  await SM.updateForageKeys();
  const report = { imported: [], skipped: [], invalid: [] };
  const parsed = new Map();
  for (const f of files) {
    const name = saveNameOf(f.name);
    if (!name) { report.invalid.push(f.name); continue; }
    try {
      const json = win.pako.inflate(f.text, { to: 'string' });
      parsed.set(name, { text: f.text, object: win.JsonEx.parse(json) });
    } catch { report.invalid.push(f.name); }
  }
  const importedGlobal = parsed.get('global')?.object;
  const slots = [];
  for (const [name, { text }] of parsed) {
    if (name === 'global') continue;
    if (SM.exists(name)) { report.skipped.push(name); continue; }
    await win.localforage.setItem(SM.forageKey(name), text);
    report.imported.push(name);
    const slot = /^file(\d+)$/.exec(name);
    if (slot) slots.push(Number(slot[1]));
  }
  // The save list shows slots from "global": add the entries of the imported slots only.
  if (slots.length) {
    let info = [];
    if (SM.exists('global')) {
      try { info = (await SM.loadObject('global')) || []; } catch { info = []; }
    }
    for (const id of slots) {
      // A renamed file has no entry in the PC's global: show at least the play time.
      let playtime = '';
      try { playtime = parsed.get(`file${id}`).object.system.playtimeText(); } catch { /* left empty */ }
      info[id] = (Array.isArray(importedGlobal) && importedGlobal[id]) ||
        { title: win.$dataSystem.gameTitle, characters: [], faces: [], playtime, timestamp: Date.now() };
    }
    await SM.saveObject('global', info);
    if (win.DataManager) win.DataManager._globalInfo = info; // the page reloads the game right after
    report.imported.push('global（一覧の該当スロットのみ）');
  }
  await SM.updateForageKeys();
  return report;
}
