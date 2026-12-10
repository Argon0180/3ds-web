#!/usr/bin/env node
// Launch test of the PC's games (PCで遊ぶ): opens every game of lan-play-server.py in a muted
// headless Edge and checks that it gets past Scene_Boot to its title (or map) without an error.
//
//   node lan-play-smoke.mjs [CONFIG] [--only id,id] [--limit N] [--timeout SECONDS] [--report FILE]
//
// Nothing of the real setup is written: the games are served by a second lan-play-server.py on
// 127.0.0.1 with a configuration of its own (a new passphrase, saves and library-meta.json in a
// temporary folder, no TLS, no rescan, no play records), so the game folders stay read only and
// the real saves (lan-saves) and play times are not touched; the browser profile is thrown away.
// Sound: Edge runs with --mute-audio and every game gets volume 0 with a suspended AudioContext.
// The result goes to the config's "smokeFile" (default smoke-results.json next to it), which the
// server reads for the 動作 tag:
//   {"version": 1, "results": {"<id>": {"status": "ok" | "check" | "fail", "reason", "scene", "ms", "at"}}}
// ok: reached a scene after Scene_Boot without errors; check: reached it, but with script errors or
// missing files; fail: an error screen, or no scene after Scene_Boot within the time limit.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(name); if (i < 0) return fallback; const v = args[i + 1]; args.splice(i, 2); return v; };
const only = (opt('--only', '') || '').split(',').filter(Boolean);
const limit = Number(opt('--limit', 0)) || Infinity;
const timeoutMs = (Number(opt('--timeout', 45)) || 45) * 1000;
const reportFile = opt('--report', '');
const configPath = path.resolve(args[0] || path.join(ROOT, 'work', 'lan-play', 'config.json'));
const EDGE = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/microsoft-edge', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'].find((p) => existsSync(p));
const PY = process.platform === 'win32' ? 'python' : 'python3';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const MUTE = `(() => {
  const quiet = () => {
    const W = window.WebAudio;
    if (W) {
      W._resumeContext = () => {}; W._onUserGesture = () => {};
      try { W._context && W._context.state !== 'closed' && W._context.suspend(); } catch (e) {}
      if (W._masterGainNode) W._masterGainNode.gain.value = 0;
      try { W.setMasterVolume && W.setMasterVolume(0); } catch (e) {}
    }
    if (window.AudioManager) { try { AudioManager.bgmVolume = AudioManager.bgsVolume = AudioManager.meVolume = AudioManager.seVolume = 0; } catch (e) {} }
    if (window.Video && Video._element) Video._element.muted = true;
    for (const m of document.querySelectorAll('audio, video')) m.muted = true;
    if (window.SceneManager) SceneManager.isGameActive = () => true; // headless: run without focus
  };
  quiet();
  const t = setInterval(quiet, 50);
  setTimeout(() => clearInterval(t), 600000);
})();`;

// What the page tells about itself (evaluated in the game window).
export const PROBE = `(() => {
  const s = window.SceneManager && SceneManager._scene;
  const name = (s && s.constructor && s.constructor.name) || '';
  const started = !!s && (typeof s.isStarted === 'function' ? s.isStarted() : typeof s.isActive === 'function' ? s.isActive() : true);
  const printer = window.Graphics && Graphics._errorPrinter;
  const error = (printer && printer.textContent || '').trim();
  return { name, started, error, engine: (window.Utils && Utils.RPGMAKER_NAME) || '' };
})()`;

// ok / check / fail from what was seen. probe: last PROBE; errors: uncaught exceptions; missing: URLs answered >= 400.
export function judge({ probe, errors = [], missing = [], timedOut = false, loadFailed = '' }) {
  if (loadFailed) return { status: 'fail', reason: `ページを開けない: ${loadFailed}` };
  if (probe?.error) return { status: 'fail', reason: `エラー表示: ${probe.error.replace(/\s+/g, ' ').slice(0, 120)}` };
  const reached = probe && probe.name && probe.name !== 'Scene_Boot' && probe.started;
  if (!reached && probe?.name && probe.name !== 'Scene_Boot') {
    // past Scene_Boot, but a scene of its own (a splash, "click to start" ...) did not finish starting
    return { status: 'check', reason: `${probe.name} で止まる（タップ待ちなどの可能性）` };
  }
  if (!reached) {
    const why = errors[0] ? `（${errors[0].slice(0, 100)}）` : missing[0] ? `（読めないファイル: ${missing[0]}）` : '';
    return { status: 'fail', reason: `${timedOut ? '制限時間内に' : ''}タイトル画面まで進まない${why}` };
  }
  if (errors.length) return { status: 'check', reason: `スクリプトのエラー ${errors.length}件: ${errors[0].slice(0, 100)}` };
  if (missing.length) return { status: 'check', reason: `読めないファイル ${missing.length}件: ${missing[0]}` };
  return { status: 'ok', reason: '' };
}

async function freePort() {
  const net = await import('node:net');
  return new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
}

async function main() {
  if (!EDGE) throw new Error('Microsoft Edge not found');
  const config = JSON.parse(readFileSync(configPath, 'utf8').replace(/^\uFEFF/, ''));
  const base = path.dirname(configPath);
  const abs = (p) => path.resolve(base, p);
  const work = mkdtempSync(path.join(tmpdir(), 'lan-smoke-'));
  const port = await freePort();
  const pass = randomBytes(12).toString('hex');
  const smokeFile = abs(config.smokeFile || 'smoke-results.json');
  const testConfig = {
    port, bind: '127.0.0.1', passphrase: pass, saveDir: path.join(work, 'saves'), tlsDir: path.join(work, 'no-tls'),
    metaFile: path.join(work, 'library-meta.json'), smokeFile: path.join(work, 'unused.json'),
    scanCache: abs(config.scanCache || 'games-cache.json'), autoRescan: false, recordPlay: false,
    gameRoots: (config.gameRoots || []).map(abs), scanDepth: config.scanDepth,
    games: (config.games || []).map((g) => ({ ...g, path: abs(g.path) })), vorbisDecoder: config.vorbisDecoder && abs(config.vorbisDecoder),
  };
  writeFileSync(path.join(work, 'config.json'), JSON.stringify(testConfig));
  const server = spawn(PY, ['-X', 'utf8', path.join(HERE, 'lan-play-server.py'), path.join(work, 'config.json')], { stdio: 'ignore' });
  const origin = `http://127.0.0.1:${port}`;
  const profile = path.join(work, 'edge');
  const cdpPort = await freePort();
  let edge = null;
  let ws = null;
  const results = {};
  try {
    for (let i = 0; i < 100; i++) { try { await fetch(origin + '/'); break; } catch { await sleep(200); } }
    edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profile}`, '--mute-audio', '--no-first-run',
      '--no-default-browser-check', '--disable-extensions', '--autoplay-policy=no-user-gesture-required', '--window-size=1280,800', 'about:blank'], { stdio: 'ignore' });
    for (let i = 0; i < 100 && !ws; i++) {
      try {
        const page = (await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json()).find((t) => t.type === 'page');
        if (page) ws = new WebSocket(page.webSocketDebuggerUrl);
      } catch { /* not yet */ }
      if (!ws) await sleep(200);
    }
    await new Promise((r) => ws.addEventListener('open', r, { once: true }));
    let seq = 0;
    const pending = new Map();
    let events = [];
    ws.addEventListener('message', (e) => {
      const msg = JSON.parse(e.data);
      if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); return; }
      if (msg.method === 'Page.javascriptDialogOpening') send('Page.handleJavaScriptDialog', { accept: false }).catch(() => {});
      if (msg.method) events.push(msg);
    });
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const n = ++seq;
      pending.set(n, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
      ws.send(JSON.stringify({ id: n, method, params }));
    });
    const evaluate = async (expression) => {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, timeout: 10000 });
      return r.exceptionDetails ? null : r.result.value;
    };
    await send('Page.enable');
    await send('Runtime.enable');
    await send('Network.enable');
    await send('Page.addScriptToEvaluateOnNewDocument', { source: MUTE });
    // login with the passphrase of this test server only
    await send('Page.navigate', { url: origin + '/' });
    await sleep(800);
    await evaluate(`fetch('/login', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'passphrase=${pass}' }).then((r) => r.status)`);
    const library = JSON.parse(await evaluate(`fetch('/api/library').then((r) => r.text())`));
    let games = library.games;
    if (only.length) games = games.filter((g) => only.includes(g.id));
    games = games.slice(0, limit);
    let n = 0;
    for (const game of games) {
      n++;
      events = [];
      const t0 = Date.now();
      const prefix = `${origin}/games/${encodeURIComponent(game.id)}/`;
      let loadFailed = '';
      try {
        const nav = await send('Page.navigate', { url: prefix + 'index.html' });
        if (nav.errorText) loadFailed = nav.errorText;
      } catch (e) { loadFailed = e.message; }
      let probe = null;
      let timedOut = true;
      while (!loadFailed && Date.now() - t0 < timeoutMs) {
        await sleep(300);
        probe = await evaluate(PROBE).catch(() => null);
        if (probe?.error) { timedOut = false; break; }
        if (probe?.name && probe.name !== 'Scene_Boot' && probe.started) {
          await sleep(2000); // errors that come right after the first scene
          probe = (await evaluate(PROBE).catch(() => null)) || probe;
          timedOut = false;
          break;
        }
      }
      const errors = events.filter((e) => e.method === 'Runtime.exceptionThrown')
        .map((e) => (e.params.exceptionDetails.exception?.description || e.params.exceptionDetails.text || '').split('\n')[0]);
      const missing = events.filter((e) => e.method === 'Network.responseReceived' && e.params.response.status >= 400 &&
        e.params.response.url.startsWith(prefix) && !e.params.response.url.includes('/__lan/'))
        .map((e) => decodeURIComponent(e.params.response.url.slice(prefix.length)));
      if (events.some((e) => e.method === 'Network.responseReceived' && e.params.response.url === prefix + 'index.html' && e.params.response.status >= 400)) {
        loadFailed = loadFailed || 'index.html';
      }
      const verdict = judge({ probe, errors, missing, timedOut, loadFailed });
      results[game.id] = { ...verdict, scene: probe?.name || '', ms: Date.now() - t0, at: new Date().toISOString(), title: game.title, engine: game.engine };
      process.stdout.write(`${n}/${games.length} ${verdict.status.padEnd(5)} ${game.engine} ${game.id} ${probe?.name || '-'} ${game.title}${verdict.reason ? ` — ${verdict.reason}` : ''}\n`);
      await send('Page.navigate', { url: 'about:blank' }).catch(() => {});
      await sleep(300);
    }
  } finally {
    try { ws?.close(); } catch { /* closed */ }
    if (edge) {
      spawnSync('taskkill', ['/PID', String(edge.pid), '/T', '/F'], { stdio: 'ignore' });
      spawnSync('powershell', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" | Where-Object { $_.CommandLine -like '*${path.basename(work)}*' } | ForEach-Object { try { Stop-Process -Id $_.ProcessId -Force -ErrorAction Stop } catch {} }`], { stdio: 'ignore' });
    }
    if (server.pid) spawnSync('taskkill', ['/PID', String(server.pid), '/T', '/F'], { stdio: 'ignore' });
    server.kill();
    await sleep(1500);
    try { rmSync(work, { recursive: true, force: true }); } catch { /* still locked */ }
  }
  // keep the results of games not tested this time (--only / --limit)
  let all = {};
  try { all = JSON.parse(readFileSync(smokeFile, 'utf8')).results || {}; } catch { /* first run */ }
  Object.assign(all, results);
  const tmp = `${smokeFile}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ version: 1, results: all }, null, 1));
  renameSync(tmp, smokeFile);
  const count = (s) => Object.values(results).filter((r) => r.status === s).length;
  const line = `tested ${Object.keys(results).length}: ok ${count('ok')}, check ${count('check')}, fail ${count('fail')} -> ${smokeFile}`;
  console.log(line);
  if (reportFile) writeFileSync(reportFile, JSON.stringify(results, null, 1));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(e.stack || e); process.exit(1); });
}
