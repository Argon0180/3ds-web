// "PCで遊ぶ（同じWi-Fi）": the PC server (scripts/lan-play-server.py, driven by lan-play-check.py with
// simulated peer addresses), the home screen part (web/gaemboy3ds-lan.js) and the relay of
// rpgmz-lan/<id>/… in the app's Service Worker (web/offline-sw.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import {
  certPageOf, fetchLanGames, LAN_KEY, LAN_TOKEN_KEY, loadLanAddress, loadLanToken, normalizeLanAddress, requestLanToken,
  saveLanAddress, saveLanToken,
} from '../web/gaemboy3ds-lan.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PY = process.platform === 'win32' ? 'python' : 'python3';
const hasPython = spawnSync(PY, ['--version']).status === 0;

let result;
function run() {
  if (result) return result;
  const work = mkdtempSync(path.join(tmpdir(), 'lan-play-'));
  try {
    const r = spawnSync(PY, ['-X', 'utf8', path.join(HERE, 'lan-play-check.py'), work], { encoding: 'utf8', timeout: 120000 });
    assert.equal(r.status, 0, r.stderr);
    result = JSON.parse(r.stdout);
    return result;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
const py = { skip: !hasPython && 'python missing' };
const memory = () => {
  const store = new Map();
  return { store, getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
};

test('server answers home-network and loopback peers only; forwarding headers and foreign Host names do not help', py, () => {
  const r = run();
  assert.equal(r.public_peer, 403);
  assert.equal(r.public_peer_spoofed_xff, 403);
  assert.equal(r.public_v6_peer, 403);
  assert.equal(r.mapped_public_peer, 403);
  assert.equal(r.public_peer_with_cookie, 403);
  assert.equal(r.save_put_public_peer, 403);
  assert.equal(r.preflight_public_peer, 403);
  assert.equal(r.private_peer, 200);
  assert.equal(r.loopback_peer, 200);
  assert.equal(r.rebind_host, 403);
  assert.equal(r.configured_host, 200);
});

test('server needs the passphrase; the session cookie is HttpOnly and signed', py, () => {
  const r = run();
  assert.equal(r.before_login_game, 401);
  assert.equal(r.before_login_saves, 401);
  assert.equal(r.wrong_pass, 401);
  assert.equal(r.cross_site_login, 403);
  assert.equal(r.login, 303);
  assert.deepEqual(r.cookie_flags, { httponly: true, samesite: true, path: true });
  assert.equal(r.forged_cookie, 401);
});

test('server gives the browser part of the game only: no runtime, save/, logs or paths outside the game folder', py, () => {
  const r = run();
  assert.equal(r.index, 200);
  assert.equal(r.index_has_shim, true);
  assert.equal(r.asset, 200);
  assert.equal(r.app_page, 200);
  assert.equal(r.app_lan_module, 200);
  assert.equal(r.plugin_folder, 200, 'a folder of a plugin (dataEx/) is served');
  assert.equal(r.top_data_file, 200, 'a data file beside index.html is served');
  assert.deepEqual(r.range, [206, '2345', 'bytes 2-5/10']);
  assert.equal(r.range_bad, 416);
  for (const [name, status] of Object.entries(r.blocked)) assert.ok([400, 404].includes(status), `${name}: ${status}`);
  assert.equal(r.bearer_runtime, 404);
});

test('saves go to the dedicated folder; the game\'s save/ is copied once and never changed', py, () => {
  const r = run();
  assert.deepEqual(r.save_list, ['file1', 'global']);
  assert.equal(r.save_read_copy, 'ORIGINAL-1');
  assert.equal(r.save_put, 204);
  assert.equal(r.save_overwrite, 204);
  assert.equal(r.save_put_no_header, 403);
  assert.equal(r.save_put_cross_site, 403);
  assert.equal(r.save_put_bad_name, 404);
  assert.equal(r.save_delete, 204);
  assert.deepEqual(r.save_list_after, ['file1', 'global']);
  assert.equal(r.save_read_after, 'NEW-1');
  assert.deepEqual(r.save_dir_files, ['.imported', 'file1.rmmzsave', 'file1.rmmzsave.bak', 'file2.rmmzsave.removed', 'file5.rmmzsave', 'global.rmmzsave']);
  assert.equal(r.original_save_unchanged, true);
});

test('games below gameRoots: MZ and MV found, copies merged, depth limited; ids from the path; "games" keep theirs', py, () => {
  const r = run();
  assert.deepEqual(r.games_before_scan, ['g1', 'mvfix'], 'without a cache only the games of "games" until the scan');
  assert.equal(r.rescan_direct, true);
  assert.equal(r.cache_written, true);
  // summary only (id, title, engine, check), hundreds of games stay small
  assert.deepEqual(r.api_games, [
    ['<hex>', 'MV Two', 'MV', false, ['check', 'engine', 'id', 'title']],
    ['<hex>', 'MZゲーム', 'MZ', false, ['check', 'engine', 'id', 'title']],
    ['g1', 'Game', 'MZ', false, ['check', 'engine', 'id', 'title']],
    ['mvfix', 'MV固定', 'MV', true, ['check', 'engine', 'id', 'title']],
  ]);
  assert.equal(r.mv_hashed_id_dropped, true, 'a game of "games" found again keeps its id (and saves)');
  assert.deepEqual(r.detail_mv2, { engine: 'MV', language: 'en', screen: [816, 624], relPath: 'A/deep/sub/MV2', check: false, fixed: false, audio: { ogg: 1, m4a: 0 } });
  assert.deepEqual(r.detail_mv2_has, ['contentSize', 'copies', 'files', 'parent', 'size', 'updated']);
  assert.deepEqual(r.detail_mvfix, { title: 'MV固定', engine: 'MV', language: 'ja', check: true, fixed: true, saves: ['file1.rpgsave', 'global.rpgsave'] });
  assert.deepEqual(r.detail_mvfix_pc_only, [{ plugin: 'NeedsPc', uses: ['require'], guarded: false }, { plugin: 'Guarded', uses: ['require'], guarded: true }],
    'switched-off plugins are not counted; a plugin checking for NW.js first is not 要確認');
  assert.deepEqual(r.detail_mz, { engine: 'MZ', screen: [1280, 720], title: 'MZゲーム' });
  assert.equal(r.detail_unknown, 404);
  assert.deepEqual(r.scan_status, { MZ: 1, MV: 2, merged: 1, found: 4, archives: 1, scanning: false }, 'node_modules and too deep folders are not entered');
  assert.equal(r.scan_depth_limited, true);
  assert.equal(r.rescan_no_header, 403);
  assert.equal(r.rescan_no_login, 401);
  assert.equal(r.rescan_other_site, 403);
  assert.equal(r.rescan, 202);
  assert.equal(r.rescan_reused, 3, 'unchanged games are not read again');
  assert.equal(r.roots_unchanged, true, 'the game folders are only read');
});

test('MV: www/ is the top of the game, its index.html gets the MV script, saves (.rpgsave) are kept on the PC', py, () => {
  const r = run();
  assert.deepEqual(r.mv_index, [200, true, false, true, true], "MV script (no MZ one), before the game's own scripts");
  assert.equal(r.mz_index_shim, true);
  assert.deepEqual(r.mv_files, { 'js/rpg_core.js': 200, 'audio/bgm/a.ogg': 200, 'Game.exe': 404, 'package.json': 404,
    'www/js/rpg_core.js': 404, 'save/file1.rpgsave': 404, 'node_modules/x/index.html': 404, 'js/../../Game.exe': 404 });
  assert.deepEqual(r.mv_decoder, [200, '// decoder'], "MZ's Ogg Vorbis decoder, taken from an MZ game found");
  assert.deepEqual(r.mv_save_list, ['file1', 'global'], 'www/save/*.rpgsave copied once');
  assert.equal(r.mv_save_read, 'MV-ORIGINAL-1');
  assert.equal(r.mv_save_put, 204);
  assert.deepEqual(r.mv2_save_list, [], 'every game has its own saves');
  assert.deepEqual(r.mv_save_files, ['.imported', 'file1.rpgsave', 'file2.rpgsave', 'global.rpgsave']);
});

test('the web app: CORS for its own origins only, a token from the passphrase, no cookies', py, () => {
  const r = run();
  assert.deepEqual(r.preflight_app, [204, 'https://3ds-web.pocket-lab.workers.dev', true, 'true']);
  assert.deepEqual(r.preflight_dev, [204, 'http://localhost:8791']);
  assert.deepEqual(r.preflight_other, [403, null]);
  assert.equal(r.preflight_lookalike, 403);
  assert.equal(r.token_bad, 401);
  assert.equal(r.token_other_site, 403);
  assert.deepEqual(r.token, [200, 'https://3ds-web.pocket-lab.workers.dev', true, false]);
  assert.deepEqual(r.bearer_games, [200, 'https://3ds-web.pocket-lab.workers.dev', 'cross-origin']);
  assert.equal(r.bearer_bad, 401);
  assert.equal(r.bearer_other_site_no_cors, null, 'other sites get no CORS header even with a token');
  assert.equal(r.bearer_index, 200);
  assert.equal(r.bearer_save_put, 204);
  assert.equal(r.bearer_save_read, 'APP-5');
  assert.equal(r.bearer_save_put_other_site, 403);
});

test('https: a CA limited to home addresses, a server certificate iOS accepts, the CA (never a key) on http', py, (t) => {
  const r = run();
  if (!r.tls) { t.skip('openssl missing'); return; }
  assert.equal(r.tls.reissue_needed, false);
  assert.ok(r.tls.days <= 825 && r.tls.days >= 390, `server certificate days ${r.tls.days}`);
  assert.equal(r.tls.ips_have_loopback, true);
  assert.deepEqual(r.tls.dns, ['localhost', 'my-pc.local']);
  assert.equal(r.tls.https_ip, 200);
  assert.equal(r.tls.https_localhost, 200);
  assert.match(r.tls.https_outside_constraints, /permitted subtree violation/, 'a certificate for other names is refused by the CA limits');
  assert.deepEqual(r.tls.ca_crt, [200, true, 'application/x-x509-ca-cert']);
  assert.deepEqual(r.tls.ca_mobileconfig, [200, true, false, 'application/x-apple-aspen-config']);
  assert.equal(r.tls.ca_page, 200);
  for (const [p, status] of Object.entries(r.tls.ca_blocked)) assert.equal(status, 404, p);
  assert.equal(r.tls.ca_rebind, 403);
});

test('home: addresses of the home network only, https unless http is written; token kept per server, passphrase never', () => {
  assert.equal(normalizeLanAddress('192.168.1.10'), 'https://192.168.1.10:8765/');
  assert.equal(normalizeLanAddress(' 192.168.1.10:9000 '), 'https://192.168.1.10:9000/');
  assert.equal(normalizeLanAddress('http://10.0.0.2:8765/games'), 'http://10.0.0.2:8765/');
  assert.equal(normalizeLanAddress('172.20.1.1'), 'https://172.20.1.1:8765/');
  assert.equal(normalizeLanAddress('My-PC.local:8765'), 'https://my-pc.local:8765/');
  for (const bad of ['', 'example.com', '8.8.8.8', '172.32.0.1', '192.169.0.1', 'https://u:p@192.168.1.10', 'javascript:alert(1)', '999.168.1.1', 'ftp://192.168.1.1']) {
    assert.equal(normalizeLanAddress(bad), null, bad);
  }
  assert.equal(certPageOf('https://192.168.1.10:8765/'), 'http://192.168.1.10:8766/');
  const storage = memory();
  saveLanAddress('https://192.168.1.10:8765/', storage);
  assert.equal(loadLanAddress(storage), 'https://192.168.1.10:8765/');
  storage.setItem(LAN_KEY, 'https://evil.example.com/');
  assert.equal(loadLanAddress(storage), null);
  const now = Date.UTC(2026, 11, 10);
  const token = { base: 'https://192.168.1.10:8765/', token: 'v1.1900000000.abc_DEF-1', expires: 1900000000 };
  saveLanToken({ ...token, passphrase: 'SECRET' }, storage);
  assert.doesNotMatch(storage.getItem(LAN_TOKEN_KEY), /SECRET|passphrase/);
  assert.deepEqual(loadLanToken(token.base, storage, now), token);
  assert.equal(loadLanToken('https://192.168.1.11:8765/', storage, now), null, 'another server');
  assert.equal(loadLanToken(token.base, storage, 1900000001 * 1000), null, 'expired');
  storage.setItem(LAN_TOKEN_KEY, '{broken');
  assert.equal(loadLanToken(token.base, storage, now), null);
  saveLanToken(null, storage);
  assert.equal(storage.getItem(LAN_TOKEN_KEY), null);
});

test('home: the PC\'s game list and the token request, and what the user sees when the PC cannot be reached', async () => {
  const calls = [];
  const ok = async (url, init) => {
    calls.push([String(url), init]);
    return Response.json([{ id: 'tsuma', title: '題名' }, { id: 'BAD ID', title: 'x' }, { id: '0123456789ab', title: 'MV', engine: 'MV', check: true, size: 5 }]);
  };
  const none = { auto: {}, state: '未プレイ', fav: false, tags: [], added: 0, played: 0 };
  assert.deepEqual(await fetchLanGames('https://192.168.1.10:8765/', 'v1.1.a', ok), { status: 'ok', tags: [], filters: [], games: [
    { ...none, id: 'tsuma', title: '題名', engine: 'MZ', check: false, auto: { engine: 'MZ' } },
    { ...none, id: '0123456789ab', title: 'MV', engine: 'MV', check: true, auto: { engine: 'MV' } }] });
  assert.equal(calls[0][0], 'https://192.168.1.10:8765/api/library', 'a PC answering /api/library too (its list) is asked once');
  assert.equal(calls[0][1].headers.Authorization, 'Bearer v1.1.a');
  assert.deepEqual(await fetchLanGames('https://x/', 't', async () => new Response('', { status: 401 })), { status: 'login' });
  assert.deepEqual(await fetchLanGames('https://x/', 't', async () => { throw new TypeError('Failed to fetch'); }), { status: 'offline' });
  const posted = [];
  const tokenOk = async (url, init) => { posted.push([String(url), init]); return Response.json({ token: 'v1.2.b', expires: 2 }); };
  assert.deepEqual(await requestLanToken('https://192.168.1.10:8765/', 'PASS', tokenOk), { status: 'ok', token: 'v1.2.b', expires: 2 });
  assert.equal(posted[0][0], 'https://192.168.1.10:8765/api/token');
  assert.equal(posted[0][1].method, 'POST');
  assert.deepEqual(JSON.parse(posted[0][1].body), { passphrase: 'PASS' });
  assert.deepEqual(await requestLanToken('https://x/', 'no', async () => new Response('', { status: 401 })), { status: 'bad' });
  assert.deepEqual(await requestLanToken('https://x/', 'no', async () => { throw new TypeError('x'); }), { status: 'offline' });
});

// The app's Service Worker, run in a VM with fake caches and network.
function worker({ config, network }) {
  const handlers = {};
  const store = new Map();
  if (config) store.set('https://app.test/__lan-config', JSON.stringify(config));
  const caches = {
    open: async (name) => ({
      match: async (url) => (name === 'gb3ds-lan' && store.has(String(url)) ? new Response(store.get(String(url))) : undefined),
      put: async () => {}, delete: async () => {},
    }),
    match: async () => undefined, has: async () => false, keys: async () => [], delete: async () => true,
  };
  const self = { location: { href: 'https://app.test/offline-sw.js' }, addEventListener: (t, fn) => { handlers[t] = fn; },
    clients: { claim: async () => {}, matchAll: async () => [] }, skipWaiting: async () => {} };
  const code = readFileSync(new URL('../web/offline-sw.js', import.meta.url), 'utf8').replace('__BUILD_VERSION__', 'test');
  vm.runInNewContext(code, { URL, Headers, Response, Request, console, self, caches, fetch: network });
  return async (url, init = {}) => {
    let promise = null;
    const request = new Request(url, init);
    handlers.fetch({ request, clientId: '', resultingClientId: '', respondWith: (p) => { promise = p; }, waitUntil: () => {} });
    return promise ? await promise : null;
  };
}

test('Service Worker relays rpgmz-lan/<id>/… to the PC with the token; saves go there too; nothing else leaves', async () => {
  const seen = [];
  const network = async (url, init) => {
    seen.push({ url: String(url), method: init.method, auth: init.headers.get('authorization'), range: init.headers.get('range'),
      lan: init.headers.get('x-lan-play'), body: init.body ? Buffer.from(init.body).toString() : null, mode: init.mode, credentials: init.credentials });
    if (String(url).endsWith('/__lan/saves/file1') && init.method === 'PUT') return new Response(null, { status: 204 });
    return new Response('DATA', { status: String(url).includes('beep') ? 206 : 200,
      headers: { 'Content-Type': 'audio/ogg', 'Content-Range': 'bytes 0-3/10', 'Set-Cookie': 'x=1', 'Access-Control-Allow-Origin': 'https://app.test' } });
  };
  const fetchSw = worker({ config: { base: 'https://192.168.1.10:8765/', token: 'v1.9.tok' }, network });
  const res = await fetchSw('https://app.test/rpgmz-lan/tsuma/audio/se/%E9%9F%B3%20beep.ogg?x=1', { headers: { Range: 'bytes=0-3' } });
  assert.equal(res.status, 206);
  assert.equal(await res.text(), 'DATA');
  assert.equal(res.headers.get('content-range'), 'bytes 0-3/10');
  assert.equal(res.headers.get('cross-origin-embedder-policy'), 'require-corp');
  assert.equal(res.headers.get('cross-origin-resource-policy'), 'same-origin');
  assert.equal(res.headers.get('set-cookie'), null);
  assert.deepEqual(seen[0], { url: 'https://192.168.1.10:8765/games/tsuma/audio/se/%E9%9F%B3%20beep.ogg?x=1', method: 'GET',
    auth: 'Bearer v1.9.tok', range: 'bytes=0-3', lan: null, body: null, mode: 'cors', credentials: 'omit' });
  const put = await fetchSw('https://app.test/rpgmz-lan/tsuma/__lan/saves/file1', { method: 'PUT', body: 'SAVE', headers: { 'X-LAN-Play': '1' } });
  assert.equal(put.status, 204);
  assert.deepEqual([seen[1].url, seen[1].method, seen[1].body, seen[1].lan], ['https://192.168.1.10:8765/games/tsuma/__lan/saves/file1', 'PUT', 'SAVE', '1']);
  // Not relayed: other paths, bad ids, other origins, POST.
  for (const [url, init] of [['https://app.test/rpgmz-lan/BAD/index.html'], ['https://app.test/rpgmz-lan/tsuma'],
    ['https://other.test/rpgmz-lan/tsuma/index.html'], ['https://app.test/rpgmz-lan/tsuma/index.html', { method: 'POST', body: 'x' }]]) {
    const before = seen.length;
    await fetchSw(url, init).catch(() => null);
    assert.equal(seen.filter((s) => s.url.includes('192.168.1.10')).length, before, url);
  }
});

test('Service Worker without a PC connection, or with the PC away: a message, no navigation', async () => {
  const none = worker({ config: null, network: async () => assert.fail('no request without a connection') });
  const res = await none('https://app.test/rpgmz-lan/tsuma/index.html', { mode: 'same-origin' });
  assert.equal(res.status, 503);
  assert.match(await res.text(), /PCのサーバーの設定がありません/);
  const away = worker({ config: { base: 'https://192.168.1.10:8765/', token: 't' }, network: async () => { throw new TypeError('Failed to fetch'); } });
  const page = await away('https://app.test/rpgmz-lan/tsuma/index.html');
  assert.equal(page.status, 502);
  assert.match(await page.text(), /PCのサーバーにつながりません/);
});

test('library: automatic tags, launch test results, play records; the user\'s tags need login, X-LAN-Play and the same site', py, () => {
  const r = run();
  assert.deepEqual(r.library_groups, ['engine', 'run', 'lang', 'screen', 'size', 'place', 'source']);
  assert.deepEqual(r.library_mvfix.auto, { engine: 'MV', run: '要確認', lang: '日本語', screen: '標準', size: '軽い', place: 'roots', source: '不明' },
    'launch test ok, but plugins need the PC: 要確認');
  assert.equal(r.library_g1_run, '非対応');
  assert.deepEqual(r.library_played, { g1: ['プレイ中', true, true], mvfix: ['プレイ中', true, true] }, 'opened games: played time and プレイ中');
  assert.equal(r.library_before_login, 401);
  assert.equal(r.meta_no_login, 401);
  assert.equal(r.meta_no_header, 403);
  assert.equal(r.meta_other_site, 403);
  assert.equal(r.meta_public_peer, 403);
  assert.deepEqual(r.meta_bad, [400, 400, 400, 400, 400, 400, 400]);
  assert.deepEqual(r.meta_create, [200, { id: 'u1', name: 'RPG' }, [{ id: 'u1', name: 'RPG' }]], 'name trimmed');
  assert.deepEqual(r.meta_create_same, { id: 'u1', name: 'RPG' }, 'same name: the same tag');
  assert.deepEqual(r.meta_bulk_tag, [200, ['g1', 'mvfix']]);
  assert.deepEqual(r.meta_state, [['g1', 'クリア'], ['mvfix', 'クリア']]);
  assert.deepEqual(r.meta_rename, [200, [{ id: 'u1', name: 'ロールプレイング' }, { id: 'u2', name: '短い' }], 400]);
  assert.deepEqual(r.meta_filter, [200, { id: 'f1', name: 'MVの短い', keys: ['engine:MV', 'user:u2', 'fav'], q: 'mv', sort: 'title' }]);
  assert.deepEqual(r.meta_delete_tag, [200, [{ id: 'u1', name: 'ロールプレイング' }], ['engine:MV', 'fav'], ['u1']], 'a deleted tag leaves games and saved filters');
  assert.deepEqual(r.meta_after, { g1: ['クリア', false, []], mvfix: ['クリア', true, ['u1']] }, 'playing again keeps the state the user chose');
  assert.deepEqual(r.meta_saved_g1, { state: 'クリア', stateBy: 'user' });
  assert.deepEqual(r.meta_files, ['library-meta.json', 'library-meta.json.bak']);
  assert.deepEqual(r.meta_delete_filter, [200, []]);
  assert.deepEqual(r.meta_from_backup, ['ロールプレイング'], 'a broken file: the copy before');
  assert.deepEqual(r.meta_failed_write, [[{ id: 'u1', name: 'A' }], []], 'a failed write: the old file, no temporary file');
  assert.equal(r.roots_unchanged, true);
});
