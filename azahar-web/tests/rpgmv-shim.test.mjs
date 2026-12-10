// RPG Maker MV inside the app (web/gaemboy3ds-rpgmv-shim.js), run in a vm with a fake game window:
// a localStorage of its own per game, saves kept by the PC, .ogg instead of missing .m4a, and the
// Ogg Vorbis fallback when the browser cannot decode it (iOS Safari).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CODE = readFileSync(path.join(HERE, '..', 'web', 'gaemboy3ds-rpgmv-shim.js'), 'utf8');
const tick = () => new Promise((r) => setTimeout(r, 0));

function storage(init = {}) {
  const map = new Map(Object.entries(init));
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)), removeItem: (k) => map.delete(k),
    key: (i) => [...map.keys()][i] ?? null, get length() { return map.size; },
  };
}

function fakeGame({ cfg, saves = {}, nativeOgg = true, down = false }) {
  const listeners = [];
  const calls = [];
  const server = new Map(Object.entries(saves));
  const real = storage({ 'other-app-key': '1', 'gb3ds-mv:other:RPG File1': 'OTHER GAME' });
  class Buffer {
    constructor(channels, length, sampleRate) {
      this.numberOfChannels = channels; this.length = length; this.sampleRate = sampleRate;
      this.duration = length / sampleRate; this.data = Array.from({ length: channels }, () => new Float32Array(length));
    }
    getChannelData(c) { return this.data[c]; }
  }
  class Ctx {
    createBuffer(c, l, r) { return new Buffer(c, l, r); }
    decodeAudioData(data, ok, err) {
      const ogg = new Uint8Array(data)[0] === 0x4f;
      setTimeout(() => { if (ogg && !nativeOgg) err(new Error('EncodingError')); else ok(new Buffer(1, 10, 10)); });
    }
  }
  const win = {
    __rpgmv: cfg,
    localStorage: real,
    location: { href: 'https://app.example/rpgmz-lan/g1/index.html' },
    URL,
    Promise, setTimeout, clearTimeout, console, Uint8Array, Float32Array, Object, Array, String, Error, JSON, Math,
    AudioContext: Ctx,
    addEventListener: (type, fn) => listeners.push([type, fn]),
    document: {
      head: { appendChild: (s) => { calls.push(['script', s.src]); setTimeout(() => s.onload()); } },
      createElement: () => ({ style: {}, remove() {} }),
      body: { appendChild: (el) => calls.push(['notice', el.textContent]) },
    },
    fetch: async (url, init) => {
      const name = decodeURIComponent(String(url).split('/__lan/saves/')[1] || '');
      calls.push([init.method, name, init.body ?? null, init.headers['X-LAN-Play']]);
      if (down) return new Response('', { status: 503 });
      if (init.method === 'GET' && !name) return new Response(JSON.stringify([...server.keys()]), { status: 200 });
      if (init.method === 'GET') return server.has(name) ? new Response(server.get(name)) : new Response('', { status: 404 });
      if (init.method === 'PUT') { server.set(name, init.body); return new Response('', { status: 204 }); }
      if (init.method === 'DELETE') { server.delete(name); return new Response('', { status: 204 }); }
      return new Response('', { status: 405 });
    },
  };
  win.window = win;
  // the parts of MV the shim changes (rpg_managers.js / rpg_core.js)
  win.LZString = { compressToBase64: (s) => `Z:${s}`, decompressFromBase64: (s) => (s == null ? '' : String(s).replace(/^Z:/, '')) };
  win.Utils = { isMobileDevice: () => true };
  win.StorageManager = {
    isLocalMode: () => true,
    webStorageKey: (id) => (id < 0 ? 'RPG Config' : id === 0 ? 'RPG Global' : `RPG File${id}`),
    save(id, json) { if (this.isLocalMode()) throw new Error('fs'); this.saveToWebStorage(id, json); },
    load(id) { return this.isLocalMode() ? null : this.loadFromWebStorage(id); },
    exists(id) { return this.isLocalMode() ? false : this.webStorageExists(id); },
    saveToWebStorage(id, json) { win.localStorage.setItem(this.webStorageKey(id), win.LZString.compressToBase64(json)); },
    loadFromWebStorage(id) { return win.LZString.decompressFromBase64(win.localStorage.getItem(this.webStorageKey(id))); },
    webStorageExists(id) { return !!win.localStorage.getItem(this.webStorageKey(id)); },
    removeWebStorage(id) { win.localStorage.removeItem(this.webStorageKey(id)); },
  };
  win.AudioManager = { audioFileExt: () => (win.Utils.isMobileDevice() ? '.m4a' : '.ogg') };
  const started = [];
  win.SceneManager = { run(scene) { started.push(scene); } };
  vm.createContext(win);
  vm.runInContext(CODE, win);
  const load = () => listeners.filter(([t]) => t === 'load').forEach(([, fn]) => fn());
  return { win, real, server, calls, started, load, Ctx };
}

test('MV: a localStorage of its own per game; other keys and other games are not seen', () => {
  const { win, real } = fakeGame({ cfg: { id: 'g1', saves: 'local', m4a: 0 } });
  win.localStorage.setItem('RPG File1', 'A');
  assert.equal(real.getItem('gb3ds-mv:g1:RPG File1'), 'A');
  assert.equal(real.getItem('RPG File1'), null);
  assert.equal(win.localStorage.getItem('RPG File1'), 'A');
  assert.equal(win.localStorage.length, 1, 'only this game\'s keys');
  assert.equal(win.localStorage.key(0), 'RPG File1');
  win.localStorage.clear();
  assert.equal(real.getItem('gb3ds-mv:other:RPG File1'), 'OTHER GAME', 'another game\'s save stays');
  assert.equal(real.getItem('other-app-key'), '1');
});

test('MV: saves kept by the PC are read before the game starts, then written in order; nothing in localStorage', async () => {
  const { win, real, server, calls, started, load } = fakeGame({ cfg: { id: 'g1', saves: 'server', m4a: 0 }, saves: { file1: 'Z:{"one":1}', global: 'Z:[1]' } });
  load();
  win.SceneManager.run('Scene_Boot');
  assert.deepEqual(started, [], 'waits for the saves');
  await tick(); await tick(); await tick(); await tick();
  assert.deepEqual(started, ['Scene_Boot']);
  const SM = win.StorageManager;
  assert.equal(SM.isLocalMode(), false);
  assert.equal(SM.exists(1), true);
  assert.equal(SM.exists(2), false);
  assert.equal(SM.load(1), '{"one":1}');
  SM.save(2, '{"two":2}');
  SM.save(2, '{"two":3}');
  SM.save(-1, '{"cfg":1}');
  assert.equal(SM.load(2), '{"two":3}', 'at once, without waiting for the PC');
  await win.__rpgmvSaves.flush();
  assert.equal(server.get('file2'), 'Z:{"two":3}', 'the last one wins');
  assert.equal(server.get('config'), 'Z:{"cfg":1}');
  const puts = calls.filter((c) => c[0] === 'PUT');
  assert.equal(puts.filter((c) => c[1] === 'file2').at(-1)[2], 'Z:{"two":3}', 'one after another for each save, the newest last');
  assert.ok(puts.every((c) => c[3] === '1'), 'X-LAN-Play on every write');
  win.StorageManager.removeWebStorage(2);
  await win.__rpgmvSaves.flush();
  assert.equal(server.has('file2'), false);
  assert.deepEqual([...real.map.keys()].filter((k) => k.includes('RPG')), ['gb3ds-mv:other:RPG File1']);
});

test('MV: when the PC cannot give the saves the game does not start (no empty save list to overwrite)', async () => {
  const { win, started, calls, load } = fakeGame({ cfg: { id: 'g1', saves: 'server', m4a: 0 }, down: true });
  load();
  win.SceneManager.run('Scene_Boot');
  await tick(); await tick(); await tick();
  assert.deepEqual(started, []);
  assert.ok(calls.some((c) => c[0] === 'notice' && /読み込めませんでした/.test(c[1])));
});

test('MV: phones ask for .m4a; a game without .m4a gets .ogg', () => {
  const none = fakeGame({ cfg: { id: 'g1', saves: 'local', m4a: 0 } });
  none.load();
  assert.equal(none.win.AudioManager.audioFileExt(), '.ogg');
  const some = fakeGame({ cfg: { id: 'g1', saves: 'local', m4a: 12 } });
  some.load();
  assert.equal(some.win.AudioManager.audioFileExt(), '.m4a');
});

function ogg(seconds, rate = 100) {
  // "OggS" page with a Vorbis identification header (rate), and a last page with the granule position
  const u = new Uint8Array(200);
  u.set([0x4f, 0x67, 0x67, 0x53], 0);
  u.set([1, 0x76, 0x6f, 0x72, 0x62, 0x69, 0x73, 0, 0, 0, 0, 2, rate & 255, rate >> 8, 0, 0], 30);
  u.set([0x4f, 0x67, 0x67, 0x53, 0, 4], 150);
  const total = seconds * rate;
  u.set([total & 255, (total >> 8) & 255, (total >> 16) & 255, 0, 0, 0, 0, 0], 156);
  return u.buffer;
}

test('MV: Ogg Vorbis the browser cannot decode goes to MZ\'s decoder; the pieces become one buffer', async () => {
  const g = fakeGame({ cfg: { id: 'g1', saves: 'local', m4a: 0, decoder: '__lan/vorbisdecoder.js' }, nativeOgg: false });
  const sent = [];
  // the decoder (js/libs/vorbisdecoder.js) gives the sound in pieces of about 5 seconds
  g.win.VorbisDecoder = class {
    constructor(ctx, onDecode) { this.ctx = ctx; this.onDecode = onDecode; }
    send(data, last) {
      sent.push([data.byteLength, last]);
      setTimeout(() => this.onDecode(this.ctx.createBuffer(2, 500, 100)));
      setTimeout(() => this.onDecode(this.ctx.createBuffer(2, 200, 100)));
    }
    destroy() { sent.push('destroy'); }
  };
  const ctx = new g.Ctx();
  const got = await new Promise((resolve, reject) => ctx.decodeAudioData(ogg(7), resolve, reject));
  assert.equal(got.length, 700);
  assert.equal(got.sampleRate, 100);
  assert.equal(got.numberOfChannels, 2);
  assert.deepEqual(sent, [[200, true], 'destroy'], 'a copy of the whole file (the browser took the first one), then done');
  // what the browser can decode itself is left to it
  const fine = fakeGame({ cfg: { id: 'g1', saves: 'local', m4a: 0, decoder: 'x' }, nativeOgg: true });
  fine.win.VorbisDecoder = class { constructor() { throw new Error('not used'); } };
  const own = await new Promise((resolve, reject) => new fine.Ctx().decodeAudioData(ogg(1), resolve, reject));
  assert.equal(own.length, 10);
});

test('MV: the decoder is loaded once, from the PC, with a script element (it starts its worker from its URL)', async () => {
  const g = fakeGame({ cfg: { id: 'g1', saves: 'local', m4a: 0, decoder: '__lan/vorbisdecoder.js' }, nativeOgg: false });
  const head = g.win.document.head.appendChild;
  g.win.document.head.appendChild = (s) => {
    g.win.VorbisDecoder = class {
      constructor(ctx, onDecode) { this.ctx = ctx; this.onDecode = onDecode; }
      send() { setTimeout(() => this.onDecode(this.ctx.createBuffer(1, 100, 100))); }
      destroy() {}
    };
    head(s);
  };
  const ctx = new g.Ctx();
  const a = await new Promise((resolve, reject) => ctx.decodeAudioData(ogg(1), resolve, reject));
  const b = await new Promise((resolve, reject) => ctx.decodeAudioData(ogg(1), resolve, reject));
  assert.equal(a.length + b.length, 200);
  assert.deepEqual(g.calls.filter((c) => c[0] === 'script'), [['script', '__lan/vorbisdecoder.js']]);
});

test('MV: the decoder declares "class VorbisDecoder" (a global name, not window.VorbisDecoder): found all the same', async () => {
  const g = fakeGame({ cfg: { id: 'g1', saves: 'local', m4a: 0, decoder: 'd.js' }, nativeOgg: false });
  vm.runInContext(`class VorbisDecoder {
    constructor(ctx, onDecode) { this.ctx = ctx; this.onDecode = onDecode; }
    send() { setTimeout(() => this.onDecode(this.ctx.createBuffer(1, 100, 100))); }
    destroy() {}
  }`, g.win);
  assert.equal(g.win.VorbisDecoder, undefined);
  const got = await new Promise((resolve, reject) => new g.Ctx().decodeAudioData(ogg(1), resolve, reject));
  assert.equal(got.length, 100);
  assert.deepEqual(g.calls.filter((c) => c[0] === 'script'), [], 'already there: not loaded again');
});

test('MV: a decoder worker that failed while starting (an error in the worker) is replaced, and the sound sent again', async () => {
  const g = fakeGame({ cfg: { id: 'g1', saves: 'local', m4a: 0, decoder: '__lan/vorbisdecoder.js', warmUpMs: 1 }, nativeOgg: false });
  const made = [];
  g.win.Worker = class extends EventTarget { constructor(src) { super(); made.push(src); } terminate() { this.ended = true; } };
  let sends = 0;
  const first = new EventTarget();
  g.win.VorbisDecoder = class {
    static worker = first;
    static instances = [];
    constructor(ctx, onDecode) { this.ctx = ctx; this.onDecode = onDecode; }
    send() {
      sends++;
      const worker = g.win.VorbisDecoder.worker;
      if (sends < 3) setTimeout(() => worker.dispatchEvent(new Event('error')));
      else setTimeout(() => this.onDecode(this.ctx.createBuffer(1, 100, 100)));
    }
    destroy() {}
  };
  const got = await new Promise((resolve, reject) => new g.Ctx().decodeAudioData(ogg(1), resolve, reject));
  assert.equal(got.length, 100);
  assert.equal(sends, 3);
  assert.deepEqual(made, ['https://app.example/rpgmz-lan/g1/__lan/vorbisdecoder.js', 'https://app.example/rpgmz-lan/g1/__lan/vorbisdecoder.js']);
  assert.notEqual(g.win.VorbisDecoder.worker, first);
});
