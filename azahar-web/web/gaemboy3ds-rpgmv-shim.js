// RPG Maker MV inside this app. Put into the game's index.html before the engine scripts, after
//   window.__rpgmv = { id, saves: 'server' | 'local', m4a: <number of .m4a / .rpgmvm files>, decoder: <url> }
// (scripts/lan-play-server.py inlines it; a downloaded package can load it the same way).
//  - localStorage of this game only: every key gets the prefix "gb3ds-mv:<id>:", so the saves
//    ("RPG File1", "RPG Global", "RPG Config") and plugins' own data of two games never mix.
//  - saves: 'server': the PC keeps them (<game>/__lan/saves/file1 ..., LZString text = .rpgsave);
//    they are read before the game starts (MV reads saves synchronously) and written in order.
//  - audio: MV asks phones for .m4a; when the game has none, .ogg is used. Ogg Vorbis the browser
//    cannot decode (iOS Safari) goes to RPG Maker MZ's decoder (vorbisdecoder.js, served by the PC).
(function () {
  'use strict';
  var cfg = window.__rpgmv || {};
  var prefix = 'gb3ds-mv:' + (cfg.id || 'game') + ':';

  // ------------------------------------------------------------ localStorage of this game only
  var real = null;
  try { real = window.localStorage; } catch (e) { real = null; }
  function ownKeys() {
    var out = [];
    for (var i = 0; real && i < real.length; i++) {
      var k = real.key(i);
      if (k && k.indexOf(prefix) === 0) out.push(k.slice(prefix.length));
    }
    return out;
  }
  var scoped = {
    getItem: function (k) { return real.getItem(prefix + k); },
    setItem: function (k, v) { real.setItem(prefix + k, String(v)); },
    removeItem: function (k) { real.removeItem(prefix + k); },
    key: function (i) { var k = ownKeys()[i]; return k === undefined ? null : k; },
    clear: function () { ownKeys().forEach(function (k) { real.removeItem(prefix + k); }); }
  };
  Object.defineProperty(scoped, 'length', { get: function () { return ownKeys().length; } });
  if (real) {
    try { Object.defineProperty(window, 'localStorage', { configurable: true, get: function () { return scoped; } }); } catch (e) { /* keep */ }
  }

  function notice(text) {
    var el = document.createElement('div');
    el.textContent = text;
    el.style.cssText = 'position:fixed;left:50%;top:12px;transform:translateX(-50%);z-index:99999;max-width:90%;'
      + 'padding:8px 14px;border-radius:10px;background:rgba(160,30,30,.92);color:#fff;font:14px sans-serif';
    (document.body || document.documentElement).appendChild(el);
    setTimeout(function () { el.remove(); }, 6000);
  }

  // ------------------------------------------------------------ saves kept by the PC
  var saves = {};
  var queue = {};
  var base = new URL('__lan/saves/', location.href).href;
  function call(method, name, body) {
    return fetch(base + (name ? encodeURIComponent(name) : ''), { method: method, body: body, cache: 'no-store',
      credentials: 'same-origin', headers: { 'X-LAN-Play': '1', 'Content-Type': 'text/plain; charset=utf-8' } });
  }
  function nameOf(id) { return id < 0 ? 'config' : id === 0 ? 'global' : 'file' + id; }
  var loaded = cfg.saves !== 'server' ? Promise.resolve() : call('GET', '').then(function (r) {
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  }).then(function (names) {
    return Promise.all(names.map(function (n) {
      return call('GET', n).then(function (r) {
        if (r.status === 404) return;
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.text().then(function (t) { saves[n] = t; });
      });
    }));
  });
  function put(name) {
    queue[name] = (queue[name] || Promise.resolve()).then(function () {
      var v = saves[name];
      return v == null ? call('DELETE', name) : call('PUT', name, v);
    }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
    }).catch(function () {
      notice('セーブをPCに保存できませんでした。PCのサーバーを確かめて、もう一度セーブしてください。');
    });
    return queue[name];
  }
  window.__rpgmvSaves = { flush: function () { return Promise.all(Object.keys(queue).map(function (k) { return queue[k]; })); } };
  function patchSaves() {
    var SM = window.StorageManager;
    if (!SM || cfg.saves !== 'server' || SM.__gb3ds) return;
    SM.__gb3ds = true;
    SM.isLocalMode = function () { return false; };
    SM.saveToWebStorage = function (id, json) {
      var n = nameOf(id);
      saves[n] = window.LZString.compressToBase64(json);
      put(n);
    };
    SM.loadFromWebStorage = function (id) { return window.LZString.decompressFromBase64(saves[nameOf(id)] || null); };
    SM.webStorageExists = function (id) { return !!saves[nameOf(id)]; };
    SM.removeWebStorage = function (id) {
      var n = nameOf(id);
      if (n in saves) { delete saves[n]; put(n); }
    };
    // after a failed save MV puts the backup (kept in this game's localStorage) back
    SM.restoreBackup = function (id) {
      var key = SM.webStorageKey(id) + 'bak';
      var v = localStorage.getItem(key);
      if (v) { saves[nameOf(id)] = v; put(nameOf(id)); localStorage.removeItem(key); }
    };
  }

  // ------------------------------------------------------------ audio
  function patchAudio() {
    var AM = window.AudioManager;
    if (!AM || !AM.audioFileExt || AM.audioFileExt.__gb3ds) return;
    var ext = AM.audioFileExt;
    AM.audioFileExt = function () {
      var e = ext.call(this);
      return e === '.m4a' && !cfg.m4a ? '.ogg' : e;
    };
    AM.audioFileExt.__gb3ds = true;
  }

  function isOgg(data) {
    if (!data || data.byteLength < 4) return false;
    var u = new Uint8Array(data, 0, 4);
    return u[0] === 0x4f && u[1] === 0x67 && u[2] === 0x67 && u[3] === 0x53; // "OggS"
  }
  // sample rate (identification header) and the last granule position (= length in samples)
  function oggInfo(u) {
    var rate = 0, total = 0, i;
    for (i = 0; i < Math.min(u.length - 16, 1024); i++) {
      if (u[i] === 1 && u[i + 1] === 0x76 && u[i + 2] === 0x6f && u[i + 3] === 0x72 && u[i + 4] === 0x62 && u[i + 5] === 0x69 && u[i + 6] === 0x73) {
        rate = (u[i + 12] | (u[i + 13] << 8) | (u[i + 14] << 16) | (u[i + 15] << 24)) >>> 0;
        break;
      }
    }
    for (i = u.length - 14; i >= Math.max(0, u.length - 65536); i--) {
      if (u[i] === 0x4f && u[i + 1] === 0x67 && u[i + 2] === 0x67 && u[i + 3] === 0x53) {
        var lo = (u[i + 6] | (u[i + 7] << 8) | (u[i + 8] << 16) | (u[i + 9] << 24)) >>> 0;
        var hi = (u[i + 10] | (u[i + 11] << 8) | (u[i + 12] << 16) | (u[i + 13] << 24)) >>> 0;
        total = hi * 4294967296 + lo;
        break;
      }
    }
    return { rate: rate, total: total };
  }
  // vorbisdecoder.js declares "class VorbisDecoder": a global name, not a property of window
  function Decoder() {
    /* global VorbisDecoder */
    return typeof VorbisDecoder === 'function' ? VorbisDecoder : null;
  }
  // The decoder's worker first compiles its WebAssembly; a sound sent before that makes it fail for
  // good ("Module._malloc is not a function"). So: wait a moment after loading it, and replace a
  // failed worker with a new one (vorbisdecoder.js keeps it in VorbisDecoder.worker).
  var WARM_UP_MS = cfg.warmUpMs >= 0 ? cfg.warmUpMs : 1500;
  var decoderLoad = null;
  function loadDecoder() {
    if (!cfg.decoder && !Decoder()) return Promise.reject(new Error('no decoder'));
    return decoderLoad || (decoderLoad = new Promise(function (resolve, reject) {
      if (Decoder()) { resolve(); return; } // the game loaded it itself
      var s = document.createElement('script');
      s.src = cfg.decoder; // a script element: the decoder starts its worker from its own URL
      s.onload = function () { setTimeout(resolve, WARM_UP_MS); };
      s.onerror = function () { decoderLoad = null; reject(new Error('decoder')); };
      document.head.appendChild(s);
    }));
  }
  function freshWorker(D) {
    try { D.worker.terminate(); } catch (e) { /* gone */ }
    var src = cfg.decoder ? new URL(cfg.decoder, location.href).href : null;
    var old = document.querySelector && document.querySelector('script[src*="vorbisdecoder"]');
    var worker = new Worker(src || old.src);
    worker.addEventListener('message', function (e) {
      var inst = D.instances && D.instances[e.data.id];
      if (inst) inst.onMessage(e.data);
    });
    D.worker = worker;
    return worker;
  }
  function join(ctx, parts) {
    var channels = parts[0].numberOfChannels, rate = parts[0].sampleRate, length = 0, i, c;
    for (i = 0; i < parts.length; i++) length += parts[i].length;
    var out = ctx.createBuffer(channels, length, rate);
    for (c = 0; c < channels; c++) {
      var data = out.getChannelData(c), at = 0;
      for (i = 0; i < parts.length; i++) { data.set(parts[i].getChannelData(Math.min(c, parts[i].numberOfChannels - 1)), at); at += parts[i].length; }
    }
    return out;
  }
  function vorbis(ctx, data) {
    return loadDecoder().then(function () {
      return new Promise(function (resolve, reject) {
        var info = oggInfo(new Uint8Array(data));
        var need = info.rate && info.total ? info.total / info.rate - 0.05 : Infinity;
        var parts = [], seconds = 0, timer = 0, over = false, tries = 0, active = false;
        var dec = null;
        var D = Decoder();
        if (!D) { reject(new Error('no decoder')); return; }
        // an error in the worker before the first piece: a new worker, a moment later, then again
        // (a failed decoder is not destroyed: that too ends in an error in the worker)
        var listening = null;
        function listen() {
          if (listening && listening.removeEventListener) listening.removeEventListener('error', workerError);
          listening = D.worker;
          if (listening && listening.addEventListener) listening.addEventListener('error', workerError);
        }
        function workerError() {
          if (over || parts.length || !active) return;
          active = false;
          clearTimeout(timer);
          if (++tries > 3) { finish(); return; }
          try { freshWorker(D); listen(); } catch (e) { finish(); return; }
          timer = setTimeout(start, WARM_UP_MS * tries);
        }
        function finish() {
          if (over) return;
          over = true;
          active = false;
          clearTimeout(timer);
          if (listening && listening.removeEventListener) listening.removeEventListener('error', workerError);
          if (parts.length) try { dec.destroy(); } catch (e) { /* gone */ }
          if (parts.length) resolve(join(ctx, parts)); else reject(new Error('vorbis'));
        }
        function start() {
          active = true;
          dec = new D(ctx, function (buffer) {
            parts.push(buffer);
            seconds += buffer.duration;
            clearTimeout(timer);
            if (seconds >= need) finish(); else timer = setTimeout(finish, 1500);
          }, finish);
          timer = setTimeout(finish, 20000);
          dec.send(data.slice(0), true);
        }
        listen();
        start();
      });
    });
  }
  window.__rpgmvVorbis = vorbis;
  [window.AudioContext, window.webkitAudioContext].forEach(function (C) {
    if (!C || !C.prototype.decodeAudioData || C.prototype.decodeAudioData.__gb3ds) return;
    var orig = C.prototype.decodeAudioData;
    var wrapped = function (data, ok, err) {
      var ctx = this;
      var copy = isOgg(data) ? data.slice(0) : null; // decodeAudioData takes the buffer away
      return new Promise(function (resolve, reject) {
        var settled = false;
        function done(b) { if (ok) ok(b); resolve(b); }
        function fail(e) { if (err) err(e); reject(e); }
        function second(e) {
          if (settled) return;
          settled = true;
          if (!copy) return fail(e);
          vorbis(ctx, copy).then(done, function () { fail(e); });
        }
        if (copy && window.__rpgmvForceVorbis) return second(new Error('forced'));
        try {
          var p = orig.call(ctx, data, function (b) { if (!settled) { settled = true; done(b); } }, second);
          if (p && p.catch) p.catch(second);
        } catch (e) { second(e); }
      }).catch(function (e) { if (!err) console.warn('audio decode failed', e); return null; });
    };
    wrapped.__gb3ds = true;
    C.prototype.decodeAudioData = wrapped;
  });

  // ------------------------------------------------------------ start
  // main.js starts the game from window.onload; this listener is added first, so it runs first.
  function canPlayVorbis() {
    try { return !!document.createElement('audio').canPlayType('audio/ogg; codecs="vorbis"'); } catch (e) { return false; }
  }
  window.addEventListener('load', function () {
    patchSaves();
    patchAudio();
    if (cfg.decoder && !canPlayVorbis()) loadDecoder().catch(function () { /* tried again on first use */ });
    var SceneM = window.SceneManager;
    if (!SceneM || !SceneM.run || cfg.saves !== 'server') return;
    var run = SceneM.run;
    SceneM.run = function (scene) {
      var self = this;
      loaded.then(function () { run.call(self, scene); }, function () {
        notice('PCからセーブを読み込めませんでした。ページを開き直してください。');
      });
    };
  });
})();
