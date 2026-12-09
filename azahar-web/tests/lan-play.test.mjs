// "PCで遊ぶ（同じWi-Fi）": the PC server (scripts/lan-play-server.py, driven by lan-play-check.py with
// simulated peer addresses) and the address button of the home screen (web/gaemboy3ds-lan.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LAN_KEY, loadLanAddress, normalizeLanAddress, saveLanAddress } from '../web/gaemboy3ds-lan.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PY = process.platform === 'win32' ? 'python' : 'python3';
const hasPython = spawnSync(PY, ['--version']).status === 0;

let result;
function run() {
  if (result) return result;
  const work = mkdtempSync(path.join(tmpdir(), 'lan-play-'));
  try {
    const r = spawnSync(PY, ['-X', 'utf8', path.join(HERE, 'lan-play-check.py'), work], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    result = JSON.parse(r.stdout);
    return result;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
const py = { skip: !hasPython && 'python missing' };

test('server answers home-network and loopback peers only; forwarding headers and foreign Host names do not help', py, () => {
  const r = run();
  assert.equal(r.public_peer, 403);
  assert.equal(r.public_peer_spoofed_xff, 403);
  assert.equal(r.public_v6_peer, 403);
  assert.equal(r.mapped_public_peer, 403);
  assert.equal(r.public_peer_with_cookie, 403);
  assert.equal(r.save_put_public_peer, 403);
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
  for (const [name, status] of Object.entries(r.blocked)) assert.equal(status, 404, name);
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
  assert.deepEqual(r.save_dir_files, ['.imported', 'file1.rmmzsave', 'file1.rmmzsave.bak', 'file2.rmmzsave.removed', 'global.rmmzsave']);
  assert.equal(r.original_save_unchanged, true);
});

test('home button accepts home-network addresses only and remembers them on the device', () => {
  assert.equal(normalizeLanAddress('192.168.1.10'), 'http://192.168.1.10:8765/');
  assert.equal(normalizeLanAddress(' 192.168.1.10:9000 '), 'http://192.168.1.10:9000/');
  assert.equal(normalizeLanAddress('http://10.0.0.2:8765/games'), 'http://10.0.0.2:8765/');
  assert.equal(normalizeLanAddress('172.20.1.1'), 'http://172.20.1.1:8765/');
  assert.equal(normalizeLanAddress('My-PC.local:8765'), 'http://my-pc.local:8765/');
  for (const bad of ['', 'example.com', '8.8.8.8', '172.32.0.1', '192.169.0.1', 'https://192.168.1.10', 'http://u:p@192.168.1.10', 'javascript:alert(1)', '999.168.1.1']) {
    assert.equal(normalizeLanAddress(bad), null, bad);
  }
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  assert.equal(loadLanAddress(storage), null);
  saveLanAddress('http://192.168.1.10:8765/', storage);
  assert.equal(store.get(LAN_KEY), 'http://192.168.1.10:8765/');
  assert.equal(loadLanAddress(storage), 'http://192.168.1.10:8765/');
  store.set(LAN_KEY, 'https://evil.example.com/');
  assert.equal(loadLanAddress(storage), null);
});
