// "マイライブラリ（非公開）": your own games, stored behind the login of the Cloudflare Worker
// (cloudflare/library-worker.js), downloaded once into this device's private storage (OPFS) and
// started from there. Nothing is uploaded from the device; saves stay in IndexedDB as before.
//
// Logged out (button): every downloaded library game is deleted from this device; saves are kept.
// Session expired (30 days) without logging out: downloaded games stay playable offline, new
// downloads need a new login.
const DIR = 'gb3ds-cloud-library';
const LOGOUT_PENDING = 'gb3ds-cloud-logout-pending';
const SAFETY_BYTES = 256 * 1024 * 1024;

export function initCloudLibrary({ boot, notice, log = () => {}, version = '26' }) {
  const $ = (id) => document.getElementById(id);
  const ui = { section: $('cloud-library'), form: $('cloud-login'), pass: $('cloud-pass'), status: $('cloud-status'),
    list: $('cloud-list'), logout: $('cloud-logout') };
  const state = { online: false, loggedIn: false, remote: [], local: new Map(), downloading: null, progress: '' };
  if (!navigator.storage?.getDirectory) {
    ui.section.hidden = false;
    ui.status.textContent = 'このブラウザーは端末内のファイル保存（OPFS）に対応していないため、非公開ライブラリを使えません。';
    ui.form.hidden = true;
    return;
  }

  const status = (text, bad = false) => { ui.status.textContent = text; ui.status.className = bad ? 'bad' : ''; };
  const size = (n) => (n >= 1073741824 ? `${(n / 1073741824).toFixed(2)} GB` : `${(n / 1048576).toFixed(0)} MB`);
  const dir = async (create = false) => (await navigator.storage.getDirectory()).getDirectoryHandle(DIR, { create });

  // Network checks never block saved games: they time out instead of hanging on a bad connection.
  async function api(path, init = {}, timeoutMs = 8000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(path, { cache: 'no-store', credentials: 'same-origin', signal: controller.signal, ...init });
    } finally {
      clearTimeout(timer);
    }
  }

  async function readLocal() {
    state.local.clear();
    let handle;
    try { handle = await dir(); } catch { return; }
    for await (const [name, entry] of handle.entries()) {
      if (entry.kind !== 'file' || !name.endsWith('.json')) continue;
      try {
        const item = JSON.parse(await (await entry.getFile()).text());
        if (item?.id) state.local.set(item.id, item);
      } catch { /* incomplete state file: ignored, download restarts */ }
    }
  }

  function button(label, onClick, alt = true) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    if (alt) b.className = 'alt';
    b.onclick = onClick;
    return b;
  }

  function render() {
    ui.section.hidden = false;
    ui.form.hidden = state.loggedIn || !state.online;
    ui.logout.hidden = !state.loggedIn && !state.local.size;
    ui.logout.textContent = state.loggedIn ? 'ログアウト（端末内のライブラリのゲームも削除）' : '端末内のライブラリのゲームを削除';
    ui.list.replaceChildren();
    const items = new Map();
    for (const item of state.remote) items.set(item.id, { ...item, remote: true });
    for (const [id, local] of state.local) items.set(id, { ...local, ...(items.get(id) || {}), local });
    for (const item of items.values()) {
      const li = document.createElement('li');
      const title = document.createElement('span');
      const local = item.local;
      const doneParts = local?.done?.length || 0;
      const pct = item.parts ? Math.floor((100 * doneParts) / item.parts) : 0;
      title.textContent = `${item.title} · ${size(item.size)}` +
        (local?.complete ? ' · 端末に保存済み' : local ? ` · ダウンロード途中 ${pct}%` : '');
      li.append(title);
      const busy = state.downloading === item.id;
      if (busy) {
        const p = document.createElement('span');
        p.className = 'cloud-progress';
        p.textContent = state.progress;
        li.append(p, button('中止', () => state.worker?.postMessage({ type: 'cancel' })));
      } else if (local?.complete) {
        li.append(button('起動', () => start(item), false), button('端末から削除', () => remove(item)));
      } else if (item.remote && state.loggedIn) {
        li.append(button(local ? `続きをダウンロード（${pct}%）` : 'ダウンロード', () => download(item), false));
        if (local) li.append(button('削除', () => remove(item)));
      } else if (local) {
        li.append(button('削除', () => remove(item)));
      }
      if (state.downloading && !busy) for (const b of li.querySelectorAll('button')) b.disabled = true;
      ui.list.append(li);
    }
  }

  async function refresh() {
    await readLocal();
    state.remote = [];
    // Saved games can be started right away, before (and whatever the result of) the login check.
    state.online = false;
    state.loggedIn = false;
    if (state.local.size) status('ログイン状態を確認しています…（端末に保存済みのゲームはすぐ起動できます）');
    render();
    try {
      if (localStorage.getItem(LOGOUT_PENDING)) {
        const res = await api('auth/logout', { method: 'POST' });
        if (res.ok) localStorage.removeItem(LOGOUT_PENDING);
      }
      const res = await api('auth/status');
      if (res.status === 503) {
        state.online = true;
        status('非公開ライブラリはサーバー側で使えません。端末に保存済みのゲームは起動できます。');
        render();
        ui.form.hidden = true;
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      state.online = true;
      state.loggedIn = !!(await res.json()).loggedIn && !localStorage.getItem(LOGOUT_PENDING);
      if (state.loggedIn) {
        const index = await api('library/index.json');
        if (index.status === 401) state.loggedIn = false;
        else if (!index.ok) throw new Error(`HTTP ${index.status}`);
        else state.remote = (await index.json()).items || [];
      }
      status(state.loggedIn ? `ログイン中 · ${state.remote.length}本` : 'ログインすると自分のゲームを選べます。');
    } catch (err) {
      state.online = false;
      state.loggedIn = false;
      const reason = err?.name === 'AbortError' ? '応答がありません' : (err.message || String(err));
      status(state.local.size ? `オフライン（${reason}）：端末に保存済みのゲームは起動できます。` : `ライブラリに接続できません（${reason}）。`, !state.local.size);
    }
    render();
  }

  ui.form.onsubmit = async (event) => {
    event.preventDefault();
    const passphrase = ui.pass.value;
    if (!passphrase.trim()) return;
    status('確認しています…');
    try {
      const res = await api('auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passphrase }) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      ui.pass.value = '';
      localStorage.removeItem(LOGOUT_PENDING);
      log('[libreria] accesso eseguito');
      await refresh();
    } catch (err) {
      status(`ログインできません: ${err.message || err}`, true);
    }
  };

  async function wipeLocal() {
    try { await (await navigator.storage.getDirectory()).removeEntry(DIR, { recursive: true }); } catch (err) {
      if (err?.name !== 'NotFoundError') throw err;
    }
  }

  ui.logout.onclick = async () => {
    const bytes = [...state.local.values()].reduce((n, i) => n + (i.size || 0), 0);
    const msg = state.loggedIn
      ? `ログアウトします。この端末に保存したライブラリのゲーム（${state.local.size}本、${size(bytes)}）も削除します。ブラウザー内のセーブは削除しません。続けますか？`
      : `この端末に保存したライブラリのゲーム（${state.local.size}本、${size(bytes)}）を削除します。ブラウザー内のセーブは削除しません。続けますか？`;
    if (!confirm(msg)) return;
    if (state.downloading) state.worker?.postMessage({ type: 'cancel' });
    try {
      await wipeLocal();
    } catch (err) {
      status(`端末内のゲームを削除できませんでした: ${err.message || err}`, true);
      return;
    }
    if (state.loggedIn) {
      try {
        const res = await api('auth/logout', { method: 'POST' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
      } catch {
        localStorage.setItem(LOGOUT_PENDING, '1'); // finished on the next visit with a connection
      }
    }
    await refresh();
    status(localStorage.getItem(LOGOUT_PENDING)
      ? '端末内のゲームを削除しました。ログアウトは次に通信できたときに完了します。'
      : state.loggedIn ? '端末内のゲームを削除しました。' : 'ログアウトし、端末内のゲームを削除しました。');
  };

  async function remove(item) {
    if (!confirm(`「${item.title}」をこの端末から削除します（${size(item.size)}）。セーブは削除しません。`)) return;
    const handle = await dir(true);
    for (const ext of ['bin', 'json']) await handle.removeEntry(`${item.id}.${ext}`).catch(() => {});
    await refresh();
  }

  async function download(item) {
    if (state.downloading) return;
    try {
      const res = await api(`library/${item.id}/manifest.json`);
      if (res.status === 401) { state.loggedIn = false; render(); throw new Error('ログインが必要です。'); }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const manifest = await res.json();
      const local = state.local.get(item.id);
      const have = local?.sha256 === manifest.sha256
        ? manifest.parts.filter((_, i) => local.done?.includes(i)).reduce((n, p) => n + p.size, 0) : 0;
      const { usage = 0, quota = 0 } = (await navigator.storage.estimate?.()) || {};
      const need = manifest.size - have + SAFETY_BYTES;
      if (quota && quota - usage < need) {
        throw new Error(`端末の空き容量が足りません（必要 ${size(need)}、利用可能 ${size(Math.max(0, quota - usage))}）。`);
      }
      const persisted = await navigator.storage.persist?.().catch(() => false);
      let wakeLock = null;
      try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { /* optional */ }
      state.downloading = item.id;
      state.progress = '準備中…';
      render();
      status(`ダウンロード中: ${item.title}。この画面を開いたままにしてください。` + (persisted ? '' : '（保存領域の永続化は許可されていません）'));
      const worker = new Worker(`./gaemboy3ds-cloud-worker.js?v=${version}`, { type: 'module' });
      state.worker = worker;
      const t0 = performance.now();
      let startBytes = -1;
      await new Promise((resolve) => {
        worker.onmessage = ({ data }) => {
          if (data.type === 'progress') {
            if (startBytes < 0) startBytes = data.bytes;
            const mbps = (data.bytes - startBytes) / 1048576 / Math.max(1, (performance.now() - t0) / 1000);
            state.progress = `${data.done}/${data.total} · ${size(data.bytes)} / ${size(data.size)}` + (data.bytes > startBytes ? ` · ${mbps.toFixed(1)} MB/s` : '');
            const p = ui.list.querySelector('.cloud-progress');
            if (p) p.textContent = state.progress;
          } else if (data.type === 'retry') {
            log(`[libreria] parte ${data.part}: ${data.error}, nuovo tentativo ${data.attempt} tra ${data.wait / 1000} s`);
            state.progress = `通信エラー、${data.wait / 1000}秒後に再試行（${data.attempt}回目）`;
            const p = ui.list.querySelector('.cloud-progress');
            if (p) p.textContent = state.progress;
          } else if (data.type === 'complete') {
            status(`ダウンロード完了: ${item.title}（全パーツをSHA-256で確認済み）`);
            resolve();
          } else if (data.type === 'failed') {
            status(data.message, true);
            if (data.auth) state.loggedIn = false;
            resolve();
          }
        };
        worker.onerror = (e) => { status(`ダウンロード処理が停止しました: ${e.message}`, true); resolve(); };
        worker.postMessage({ type: 'download', manifest });
      });
      worker.terminate();
      wakeLock?.release?.().catch(() => {});
    } catch (err) {
      status(err.message || String(err), true);
    } finally {
      state.downloading = null;
      state.worker = null;
      const keep = ui.status.textContent;
      const bad = ui.status.className;
      await refresh();
      ui.status.textContent = keep;
      ui.status.className = bad;
    }
  }

  async function start(item) {
    try {
      const handle = await dir();
      const file = await (await handle.getFileHandle(`${item.id}.bin`)).getFile();
      if (file.size !== item.size) throw new Error('端末内のファイルの大きさが一致しません。削除してダウンロードし直してください。');
      log(`[libreria] avvio dalla copia locale ${item.fileName}`);
      boot(file, { name: item.fileName, noMirror: true });
    } catch (err) {
      notice(`起動できません: ${err.message || err}`, 'bad');
    }
  }

  refresh();
  return { refresh };
}
