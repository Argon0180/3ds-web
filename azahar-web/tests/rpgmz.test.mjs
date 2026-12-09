// RPG Maker MZ in the private library: packer (scripts/make-rpgmz-package.py), archive reader and
// unpacking (web/gaemboy3ds-rpgmz.js), offline-only serving (web/offline-sw.js) and save import.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  cacheName, entryKey, importSaves, readHeader, readyInfo, removeCaches, saveNameOf, unpack,
} from '../web/gaemboy3ds-rpgmz.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(here, '..', 'scripts', 'make-rpgmz-package.py');
const SW = fs.readFileSync(path.join(here, '..', 'web', 'offline-sw.js'), 'utf8');
const PY = process.platform === 'win32' ? 'python' : 'python3';
const hasPython = spawnSync(PY, ['--version']).status === 0;
const BASE = 'https://example.test/';
const ID = '0123456789abcdef';

function python(args) {
  const r = spawnSync(PY, ['-X', 'utf8', SCRIPT, ...args], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr || r.stdout);
  return r.stdout;
}

function makeGame() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rpgmz-test-'));
  const files = {
    'index.html': '<!doctype html><script src="js/main.js"></script>',
    'js/rmmz_core.js': '// core',
    'js/main.js': '// main',
    'js/plugins/Ok.js': '// plugin',
    'data/System.json': JSON.stringify({ advanced: { gameId: 4242 } }),
    'img/pictures/タイトル.png_': 'encrypted-image',
    'img/characters/$01-01.png_': 'chara',
    'audio/bgm/Theme 1.ogg_': 'x'.repeat(5000),
    'fonts/mplus.woff': 'font',
    // NW.js runtime, saves and logs: never packed
    'Game.exe': 'MZ', 'nw.dll': 'dll', 'locales/ja.pak': 'pak', 'save/file1.rmmzsave': 'save', 'debug.log': 'log',
  };
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  return { dir, files };
}

// Cache Storage double: put/match by URL, match(url, {cacheName}) never creates a cache.
function fakeCaches() {
  const store = new Map();
  const open = async (name) => {
    if (!store.has(name)) store.set(name, new Map());
    const m = store.get(name);
    return {
      put: async (url, res) => { m.set(String(url), { body: new Uint8Array(await res.arrayBuffer()), headers: [...res.headers] }); },
      match: async (url) => { const e = m.get(String(url)); return e && new Response(e.body, { headers: e.headers }); },
      keys: async () => [...m.keys()],
    };
  };
  return {
    store,
    open,
    has: async (n) => store.has(n),
    delete: async (n) => store.delete(n),
    keys: async () => [...store.keys()],
    match: async (url, opts = {}) => {
      const names = opts.cacheName ? [opts.cacheName] : [...store.keys()];
      for (const n of names) {
        if (!store.has(n)) continue;
        const hit = await (await open(n)).match(url);
        if (hit) return hit;
      }
      return undefined;
    },
  };
}

function serviceWorker(caches) {
  const handlers = {};
  let network = 0;
  const self = { location: { href: `${BASE}offline-sw.js` }, skipWaiting: async () => {},
    clients: { claim: async () => {}, matchAll: async () => [] }, addEventListener: (t, fn) => { handlers[t] = fn; } };
  const fetch = async () => { network++; return new Response('network', { status: 200 }); };
  vm.runInNewContext(SW.replace('__BUILD_VERSION__', 'test'), { URL, Headers, Response, console, self, caches, fetch });
  const get = async (url, method = 'GET') => {
    let p = null;
    handlers.fetch({ request: { url, method, mode: 'cors' }, clientId: '', resultingClientId: '', respondWith: (v) => { p = v; }, waitUntil() {} });
    return p && (await p);
  };
  return { get, network: () => network, context: handlers };
}

test('packer keeps only the browser part of the game and its archive reads back byte for byte', { skip: !hasPython && 'python missing' }, async () => {
  const { dir, files } = makeGame();
  const archive = path.join(dir, '..', `${path.basename(dir)}.rpgmzpack`);
  try {
    const out = JSON.parse(python(['pack', dir, 'テスト', archive]));
    assert.equal(out.files, 9);
    assert.deepEqual(out.plugin_warnings, []);
    const blob = new Blob([fs.readFileSync(archive)]);
    const { header, dataStart } = await readHeader(blob);
    assert.equal(header.title, 'テスト');
    assert.equal(header.gameId, 4242);
    const names = header.files.map((f) => f[0]).sort();
    assert.deepEqual(names, Object.keys(files).filter((n) => /^(index\.html|js\/|data\/|img\/|audio\/|fonts\/)/.test(n)).sort());
    for (const [name, offset, size] of header.files) {
      const text = await blob.slice(dataStart + offset, dataStart + offset + size).text();
      assert.equal(text, files[name], name);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(archive, { force: true });
  }
});

test('packer adds the game to a library index with kind "rpgmz" in 24 MiB parts', { skip: !hasPython && 'python missing' }, () => {
  const { dir } = makeGame();
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'rpgmz-work-'));
  try {
    const library = path.join(work, 'library');
    python([dir, 'テスト', path.join(work, 'build'), library]);
    const index = JSON.parse(fs.readFileSync(path.join(library, 'index.json'), 'utf8'));
    assert.equal(index.items.length, 1);
    const [item] = index.items;
    assert.equal(item.kind, 'rpgmz');
    assert.equal(item.partSize, 24 * 1024 * 1024);
    assert.match(item.id, /^[0-9a-f]{16}$/);
    const manifest = JSON.parse(fs.readFileSync(path.join(library, item.id, 'manifest.json'), 'utf8'));
    assert.equal(manifest.kind, 'rpgmz');
    assert.equal(manifest.files, 9);
    assert.ok(fs.statSync(path.join(library, item.id, '0000.bin')).size <= 25 * 1024 * 1024);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(work, { recursive: true, force: true });
  }
});

function archiveOf(files, { title = 'T', mutate = (h) => h } = {}) {
  const enc = new TextEncoder();
  const bodies = files.map(([name, text]) => [name, enc.encode(text)]);
  let offset = 0;
  const list = bodies.map(([name, b]) => { const e = [name, offset, b.length]; offset += b.length; return e; });
  const header = enc.encode(JSON.stringify(mutate({ version: 1, title, gameId: 7, files: list })));
  const head = new Uint8Array(12);
  head.set(enc.encode('RPGMZPK1'));
  new DataView(head.buffer).setUint32(8, header.length, true);
  return new Blob([head, header, ...bodies.map(([, b]) => b)]);
}

test('archive reader rejects other files, unsafe paths and wrong sizes', async () => {
  await assert.rejects(readHeader(new Blob(['PK\x03\x04 not an archive at all'])), /パッケージではありません/);
  await assert.rejects(readHeader(archiveOf([['../index.html', 'x']])), /目録が壊れています/);
  await assert.rejects(readHeader(archiveOf([['index.html', 'x']], { mutate: (h) => ({ ...h, files: [['index.html', 0, 5]] }) })), /大きさ/);
  await assert.rejects(readHeader(archiveOf([['js/main.js', 'x']])), /index\.html/);
  const ok = await readHeader(archiveOf([['index.html', 'x'], ['js/main.js', 'y']]));
  assert.equal(ok.header.files.length, 2);
});

test('unpacked games are served from the device only, case-insensitively, with isolation headers', async () => {
  const caches = fakeCaches();
  const blob = archiveOf([['index.html', '<p>game'], ['img/tilesets/ModernCity_A1.png_', 'tiles'],
    ['img/characters/$01-01.png_', 'hero'], ['img/pictures/タイトル 1.png_', 'title'], ['js/main.js', 'main']], { title: 'ゲーム' });
  const progress = [];
  const ready = await unpack({ blob, cachesApi: caches, base: BASE, id: ID, sha256: 'abc', onProgress: (d, t) => progress.push([d, t]) });
  assert.equal(ready.files, 5);
  assert.deepEqual(progress.at(-1), [5, 5]);
  assert.deepEqual(await readyInfo(ID, { cachesApi: caches, base: BASE }), ready);

  const sw = serviceWorker(caches);
  const body = async (url) => { const r = await sw.get(url); return [r.status, await r.text(), r.headers]; };
  const [status, text, headers] = await body(`${BASE}rpgmz/${ID}/index.html`);
  assert.equal(status, 200);
  assert.equal(text, '<p>game');
  assert.equal(headers.get('Content-Type'), 'text/html; charset=utf-8');
  assert.equal(headers.get('Cross-Origin-Embedder-Policy'), 'require-corp');
  assert.equal(headers.get('Cross-Origin-Resource-Policy'), 'same-origin');
  // The game asks for "Moderncity_A1" while the file is "ModernCity_A1" (fine on Windows).
  assert.equal((await body(`${BASE}rpgmz/${ID}/img/tilesets/Moderncity_A1.png_`))[1], 'tiles');
  assert.equal((await body(`${BASE}rpgmz/${ID}/img/characters/%2401-01.png_`))[1], 'hero');
  assert.equal((await body(`${BASE}rpgmz/${ID}/img/pictures/${encodeURIComponent('タイトル 1')}.png_`))[1], 'title');
  assert.equal((await body(`${BASE}rpgmz/${ID}/js/main.js?ver=2`))[1], 'main');
  assert.equal((await body(`${BASE}rpgmz/${ID}/img/missing.png_`))[0], 404);
  assert.equal((await body(`${BASE}rpgmz/fedcba9876543210/index.html`))[0], 404, 'other id: not unpacked');
  assert.equal(sw.network(), 0, 'game files never go to the network');
  assert.ok(!caches.store.has(cacheName('fedcba9876543210')), 'a miss does not create a cache');
});

test('entryKey (unpacking) and the service worker agree on every request spelling', () => {
  const ctx = { URL, Headers, Response, console, caches: {}, fetch: async () => {},
    self: { location: { href: `${BASE}offline-sw.js` }, addEventListener() {} } };
  vm.runInNewContext(`${SW.replace('__BUILD_VERSION__', 't')}\nthis.rpgmzKey = rpgmzKey;`, ctx);
  const nfd = 'ガ'.normalize('NFD');
  for (const name of ['img/characters/$01-01.png_', 'img/characters/!$idou.png_', 'audio/se/Cursor (1).ogg_',
    'img/pictures/タイトル 1.png_', `img/faces/${nfd}.png_`, 'data/Map001.json', "img/x/it's#1.png_"]) {
    const requested = name.split('/').map((s) => encodeURIComponent(s)).join('/');
    assert.equal(ctx.rpgmzKey(requested), entryKey(name), name);
    assert.equal(ctx.rpgmzKey(requested.toUpperCase()), entryKey(name), `${name} in capitals`);
  }
});

test('removing a game removes only its unpacked cache; logging out removes all of them', async () => {
  const caches = fakeCaches();
  for (const n of [cacheName(ID), cacheName('fedcba9876543210'), '3ds-web-abc', '3ds-web-meta']) await caches.open(n);
  await removeCaches({ cachesApi: caches, id: ID });
  assert.deepEqual([...caches.store.keys()].sort(), ['3ds-web-abc', '3ds-web-meta', cacheName('fedcba9876543210')].sort());
  await removeCaches({ cachesApi: caches });
  assert.deepEqual([...caches.store.keys()].sort(), ['3ds-web-abc', '3ds-web-meta']);
});

test('PC saves are imported into empty slots only; existing browser saves are kept', async () => {
  assert.equal(saveNameOf('File1.rmmzsave'), 'file1');
  assert.equal(saveNameOf('C:\\game\\save\\global.rmmzsave'), 'global');
  assert.equal(saveNameOf('file1.rmmzsave_'), null);
  assert.equal(saveNameOf('notes.txt'), null);
  assert.equal(saveNameOf('file05.rmmzsave'), null, 'MZ never writes leading zeros');
  // The double stores "deflated" text as "Z:" + JSON; real files are pako binary strings.
  const zip = (o) => `Z:${JSON.stringify(o)}`;
  const forage = new Map([['rmmzsave.7.file1', 'browser save 1'], ['rmmzsave.7.global', zip([null, { title: 'browser 1' }])]]);
  const SM = {
    _keys: [],
    forageKey: (n) => `rmmzsave.7.${n}`,
    updateForageKeys: async () => { SM._keys = [...forage.keys()]; },
    exists: (n) => SM._keys.includes(SM.forageKey(n)),
    loadObject: async (n) => JSON.parse(forage.get(SM.forageKey(n)).slice(2)),
    saveObject: async (n, o) => { forage.set(SM.forageKey(n), zip(o)); },
  };
  const win = {
    StorageManager: SM, DataManager: {}, $dataSystem: { gameTitle: 'G' }, JsonEx: { parse: JSON.parse },
    pako: { inflate: (text) => { if (!text.startsWith('Z:')) throw new Error('bad'); return text.slice(2); } },
    localforage: { setItem: async (k, v) => { forage.set(k, v); } },
  };
  const report = await importSaves(win, [
    { name: 'file1.rmmzsave', text: zip({ pc: 1 }) },
    { name: 'file2.rmmzsave', text: zip({ pc: 2 }) },
    { name: 'global.rmmzsave', text: zip([null, { title: 'pc 1' }, { title: 'pc 2' }]) },
    { name: 'config.rmmzsave', text: 'not deflated' },
    { name: 'readme.txt', text: '' },
  ]);
  assert.deepEqual(report.skipped, ['file1']);
  assert.deepEqual(report.invalid, ['config.rmmzsave', 'readme.txt']);
  assert.ok(report.imported.includes('file2'));
  assert.equal(forage.get('rmmzsave.7.file1'), 'browser save 1', 'existing save untouched');
  assert.equal(forage.get('rmmzsave.7.file2'), zip({ pc: 2 }), 'stored exactly as the PC file text');
  const global = JSON.parse(forage.get('rmmzsave.7.global').slice(2));
  assert.deepEqual(global, [null, { title: 'browser 1' }, { title: 'pc 2' }], 'list keeps the browser slot, adds the imported one');
  assert.deepEqual(win.DataManager._globalInfo, global);
});

test('offline worker still leaves private library and API requests to the network', async () => {
  const sw = serviceWorker(fakeCaches());
  for (const url of [`${BASE}library/${ID}/0000.bin`, `${BASE}auth/status`, `${BASE}api/release`]) {
    let called = false;
    sw.context.fetch({ request: { url, method: 'GET' }, respondWith: () => { called = true; } });
    assert.equal(called, false, url);
  }
});
