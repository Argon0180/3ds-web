// Downloads one private-library item into the origin private file system (OPFS), part by part.
// Only one part (<= 24 MiB) is in memory at a time: it is fetched, checked against the SHA-256 in
// the manifest, written at its offset with a synchronous access handle, read back and checked again.
// Progress is stored next to the file, so an interrupted download resumes with the missing parts.
// RPG Maker MZ items (kind "rpgmz") are then unpacked into Cache Storage (gaemboy3ds-rpgmz.js) and
// the archive is truncated to free the space; "extracted" in the state file records that.
import { unpack } from './gaemboy3ds-rpgmz.js?v=26';

const DIR = 'gb3ds-cloud-library';
const ATTEMPTS = 5;
const TIMEOUT_MS = 120000;
let controller = null;
let cancelled = false;

const post = (type, data = {}) => self.postMessage({ type, ...data });
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
class Stop extends Error {}

async function fetchPart(url) {
  controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { cache: 'no-store', credentials: 'same-origin', signal: controller.signal });
    if (res.status === 401) throw new Stop('ログインの有効期限が切れました。もう一度ログインしてください（ダウンロード済みの部分は残ります）。');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  } finally {
    clearTimeout(timer);
  }
}

async function run(manifest) {
  const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(DIR, { create: true });
  const bin = await (await dir.getFileHandle(`${manifest.id}.bin`, { create: true })).createSyncAccessHandle();
  const meta = await (await dir.getFileHandle(`${manifest.id}.json`, { create: true })).createSyncAccessHandle();
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  let state = null;
  try {
    const old = new Uint8Array(meta.getSize());
    meta.read(old, { at: 0 });
    state = JSON.parse(decoder.decode(old));
  } catch { /* new download */ }
  if (!state || state.sha256 !== manifest.sha256 || state.size !== manifest.size) {
    state = { id: manifest.id, title: manifest.title, fileName: manifest.fileName, size: manifest.size,
      sha256: manifest.sha256, parts: manifest.parts.length, done: [], complete: false };
    if (manifest.kind) state.kind = manifest.kind;
    bin.truncate(0);
  }
  const save = () => {
    const bytes = encoder.encode(JSON.stringify(state));
    meta.truncate(0);
    meta.write(bytes, { at: 0 });
    meta.flush();
  };
  try {
    if (bin.getSize() !== manifest.size) bin.truncate(manifest.size);
    save();
    const done = new Set(state.done);
    let bytes = manifest.parts.filter((_, i) => done.has(i)).reduce((n, p) => n + p.size, 0);
    post('progress', { done: done.size, total: manifest.parts.length, bytes, size: manifest.size });
    for (const [i, part] of manifest.parts.entries()) {
      if (done.has(i)) continue;
      for (let attempt = 1; ; attempt++) {
        if (cancelled) throw new Stop('ダウンロードを中止しました（ダウンロード済みの部分は残ります）。');
        try {
          const data = await fetchPart(new URL(`library/${manifest.id}/${part.name}`, self.location).href);
          if (data.length !== part.size) throw new Error(`サイズ不一致 ${data.length}/${part.size}`);
          if (hex(await crypto.subtle.digest('SHA-256', data)) !== part.sha256) throw new Error('SHA-256不一致（受信データ）');
          bin.write(data, { at: part.offset });
          bin.flush();
          const back = new Uint8Array(part.size);
          if (bin.read(back, { at: part.offset }) !== part.size ||
              hex(await crypto.subtle.digest('SHA-256', back)) !== part.sha256) throw new Error('SHA-256不一致（書き込み後）');
          break;
        } catch (err) {
          if (err instanceof Stop) throw err;
          if (cancelled) throw new Stop('ダウンロードを中止しました（ダウンロード済みの部分は残ります）。');
          if (err?.name === 'QuotaExceededError') throw new Stop('端末の空き容量が足りません。');
          if (attempt >= ATTEMPTS) throw new Stop(`取得に失敗しました（${part.name}: ${err.message || err}）。通信を確認して「続きをダウンロード」を押してください。`);
          const wait = Math.min(30000, 2000 * 2 ** (attempt - 1));
          post('retry', { part: i, attempt, wait, error: String(err.message || err) });
          await sleep(wait);
        }
      }
      done.add(i);
      state.done = [...done].sort((a, b) => a - b);
      bytes += part.size;
      save();
      post('progress', { done: done.size, total: manifest.parts.length, bytes, size: manifest.size });
    }
    state.complete = done.size === manifest.parts.length && bin.getSize() === manifest.size;
    save();
    if (!state.complete) throw new Stop('一部の取得が完了していません。');
  } finally {
    bin.close();
    meta.close();
  }
  if (manifest.kind === 'rpgmz') await extract(manifest.id);
  post('complete', { id: manifest.id });
}

async function editState(dir, id, change) {
  const meta = await (await dir.getFileHandle(`${id}.json`)).createSyncAccessHandle();
  try {
    const old = new Uint8Array(meta.getSize());
    meta.read(old, { at: 0 });
    const state = change(JSON.parse(new TextDecoder().decode(old)));
    const bytes = new TextEncoder().encode(JSON.stringify(state));
    meta.truncate(0);
    meta.write(bytes, { at: 0 });
    meta.flush();
    return state;
  } finally {
    meta.close();
  }
}

// Unpacks a downloaded RPG Maker MZ archive, then frees the archive's space.
async function extract(id) {
  const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(DIR);
  const handle = await dir.getFileHandle(`${id}.bin`);
  const file = await handle.getFile();
  const state = await editState(dir, id, (s) => s);
  if (!state.complete || file.size !== state.size) throw new Stop('端末内のデータが欠けています。削除してダウンロードし直してください。');
  post('extract', { done: 0, total: 0 });
  try {
    await unpack({ blob: file, base: new URL('./', self.location).href, id, sha256: state.sha256,
      onProgress: (done, total) => post('extract', { done, total }) });
  } catch (err) {
    if (err?.name === 'QuotaExceededError') throw new Stop('端末の空き容量が足りないため展開できません。');
    throw new Stop(`展開できませんでした: ${err?.message || err}`);
  }
  const bin = await handle.createSyncAccessHandle();
  try { bin.truncate(0); bin.flush(); } finally { bin.close(); }
  await editState(dir, id, (s) => ({ ...s, extracted: true }));
}

// The unpacked cache was lost (storage cleared) after the archive was freed: start over.
async function reset(id) {
  const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(DIR);
  await editState(dir, id, (s) => ({ ...s, done: [], complete: false, extracted: false }));
}

self.onmessage = async ({ data }) => {
  if (data.type === 'cancel') {
    cancelled = true;
    controller?.abort();
    return;
  }
  if (!['download', 'extract', 'reset'].includes(data.type)) return;
  try {
    if (data.type === 'extract') {
      await extract(data.id);
      post('complete', { id: data.id });
    } else if (data.type === 'reset') {
      await reset(data.id);
      post('complete', { id: data.id });
    } else {
      await run(data.manifest);
    }
  } catch (err) {
    post('failed', { message: err instanceof Stop ? err.message : `${err?.name || 'Error'}: ${err?.message || err}`,
      auth: /ログイン/.test(err?.message || '') });
  }
};
