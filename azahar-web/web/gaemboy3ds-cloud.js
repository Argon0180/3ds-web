// "マイライブラリ（非公開）": your own games, stored behind the login of the Cloudflare Worker
// (cloudflare/library-worker.js), downloaded once into this device's private storage (OPFS) and
// started from there. Nothing is uploaded from the device; saves stay in IndexedDB as before.
//
// Logged out (button): every downloaded library game is deleted from this device; saves are kept.
// Session expired (30 days) without logging out: downloaded games stay playable offline, new
// downloads need a new login.
import { readyInfo, removeCaches } from './gaemboy3ds-rpgmz.js?v=26';
import { createLan } from './gaemboy3ds-lan.js?v=26';
import { countByPlatform, EMPTY_TEXT, loadPlatform, PLATFORM_LABELS, platformOf, PLATFORMS, savePlatform } from './gaemboy3ds-platform.js?v=26';

const DIR = 'gb3ds-cloud-library';
const LOGOUT_PENDING = 'gb3ds-cloud-logout-pending';
const SAFETY_BYTES = 256 * 1024 * 1024;
const LAST_KEY = 'gb3ds-cloud-last'; // id of the library game started last (display only)
export const LAN_PAGE = 60; // PC games shown at first, and added by every "もっと見る"

// Short card names and abstract thumbnail styles (CSS classes, no game artwork).
const THEMES = [
  [/オメガルビー|omega\s*ruby/i, 'オメガルビー', 't-ruby'],
  [/ウルトラサン|ultra\s*sun/i, 'ウルトラサン', 't-sun'],
  [/ビッグバン|big\s*bang/i, 'ビッグバン', 't-bigbang'],
  [/WARS/i, 'WARS', 't-wars'],
];
export function themeOf(title = '') {
  const hit = THEMES.find(([re]) => re.test(title));
  return hit ? { short: hit[1], theme: hit[2] } : { short: title, theme: 't-default' };
}

export function initCloudLibrary({ boot, notice, log = () => {}, version = '26' }) {
  const $ = (id) => document.getElementById(id);
  const ui = { section: $('cloud-library'), form: $('cloud-login'), pass: $('cloud-pass'), status: $('cloud-status'),
    list: $('cloud-list'), logout: $('cloud-logout'), title: $('cloud-title'), manage: $('cloud-manage'),
    recent: $('cloud-recent'), recentWrap: $('cloud-recent-wrap'), head: $('cloud-head'), empty: $('cloud-empty'),
    tabs: $('platform-tabs'), view: $('selection-view') };
  const state = { lanShown: LAN_PAGE, online: false, loggedIn: false, remote: [], local: new Map(), downloading: null, progress: '',
    platform: loadPlatform() };
  if (!navigator.storage?.getDirectory) {
    ui.section.hidden = false;
    ui.status.textContent = 'このブラウザーは端末内のファイル保存（OPFS）に対応していないため、非公開ライブラリを使えません。';
    ui.form.hidden = true;
    ui.title.hidden = true;
    return;
  }

  // PC games of the home network (gaemboy3ds-lan.js): listed in the PC tab, played from the PC.
  // The first check runs after this function has set everything up (render needs it).
  const lan = createLan({ onChange: () => render() });
  const lanGames = () => (lan.state.status === 'ok' ? lan.state.games : []);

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

  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const lanCards = new Map();
  function lanCard(game) {
    const key = `${game.id}|${game.title}|${game.engine}|${game.check}`;
    let li = lanCards.get(key);
    if (li) return li;
    li = el('li', 'game-card');
    li.title = game.title;
    li.append(thumb(game), el('div', 'game-name', themeOf(game.title).short),
      el('span', 'chip lan', `PC · ${game.engine || 'MZ'}${game.check ? ' · 要確認' : ''}`));
    const actions = el('div', 'card-actions');
    actions.append(button('遊ぶ（PCから）', () => { location.href = `./rpgmz.html?pc=${encodeURIComponent(game.id)}`; }, false));
    li.append(actions);
    if (lanCards.size > 2000) lanCards.clear();
    lanCards.set(key, li);
    return li;
  }
  function thumb(item) {
    const node = el('div', `thumb ${themeOf(item.title).theme}`);
    node.setAttribute('aria-hidden', 'true');
    return node;
  }
  function info(item) {
    const local = item.local;
    const pct = item.parts ? Math.floor((100 * (local?.done?.length || 0)) / item.parts) : 0;
    const busy = state.downloading === item.id;
    const kind = item.kind === 'rpgmz' ? 'MZ · ' : '';
    return { local, pct, busy,
      chip: kind + (busy ? 'ダウンロード中' : local?.complete ? '端末に保存済み' : local ? `ダウンロード途中 ${pct}%` : `未ダウンロード · ${size(item.size)}`) };
  }

  function render() {
    ui.section.hidden = false;
    ui.form.hidden = state.loggedIn || !state.online;
    ui.logout.hidden = !state.loggedIn && !state.local.size;
    ui.logout.textContent = state.loggedIn ? 'ログアウト（端末内のライブラリのゲームも削除）' : '端末内のライブラリのゲームを削除';
    ui.list.replaceChildren();
    ui.manage?.replaceChildren();
    const items = new Map();
    for (const item of state.remote) items.set(item.id, { ...item, remote: true });
    for (const [id, local] of state.local) items.set(id, { ...local, ...(items.get(id) || {}), local });
    // PC games of the library are for playing away from home: not yet downloaded ones are listed
    // in the "…" sheet ("ダウンロード（外出先用）"), not in the PC tab (it shows the PC's own games).
    const awayOnly = (item) => item.kind === 'rpgmz' && !item.local && state.downloading !== item.id;
    const shown = new Map([...items].filter(([, item]) => !awayOnly(item)));
    if (ui.head) ui.head.hidden = !items.size && !lanGames().length; else ui.title.hidden = !items.size;
    renderTabs(shown, lanGames().length);
    const order = (item) => { const i = THEMES.findIndex(([re]) => re.test(item.title || '')); return i < 0 ? THEMES.length : i; };
    for (const item of [...items.values()].sort((a, b) => order(a) - order(b))) {
      const { local, pct, busy, chip } = info(item);
      if (awayOnly(item)) {
        if (ui.manage && item.remote && state.loggedIn) {
          const row = el('li');
          const label = el('span', '', item.title);
          label.append(el('small', '', `外出先用 · ${size(item.size)}（家ではPCタブの「遊ぶ（PCから）」）`));
          const get = button('ダウンロード（外出先用）', () => download(item));
          get.setAttribute('data-close-sheet', '');
          get.disabled = !!state.downloading;
          row.append(label, get);
          ui.manage.append(row);
        }
        continue;
      }
      const li = el('li', 'game-card');
      // Cards of the other tab stay in the list, hidden, so a running download keeps its progress row.
      li.hidden = !!ui.tabs && platformOf(item) !== state.platform;
      li.append(thumb(item), el('div', 'game-name', themeOf(item.title).short), el('span', 'chip', chip));
      li.title = item.title;
      const actions = el('div', 'card-actions');
      if (busy) {
        li.append(el('div', 'cloud-progress', state.progress));
        actions.append(button('中止', () => state.worker?.postMessage({ type: 'cancel' })));
      } else if (local?.complete) {
        actions.append(button('起動', () => start(item), false));
      } else if (item.remote && state.loggedIn) {
        actions.append(button(local ? `続きをダウンロード（${pct}%）` : 'ダウンロード', () => download(item), false));
      }
      li.append(actions);
      if (state.downloading && !busy) for (const b of li.querySelectorAll('button')) b.disabled = true;
      ui.list.append(li);
      // Removing a downloaded copy lives in the "…" sheet, away from the play buttons.
      if (local && ui.manage) {
        const row = el('li');
        const label = el('span', '', item.title);
        label.append(el('small', '', `${size(item.size)} · ${local.complete ? '端末に保存済み' : `ダウンロード途中 ${pct}%`}`));
        const del = button(local.complete ? '端末から削除' : '削除', () => remove(item));
        del.disabled = !!state.downloading;
        row.append(label, del);
        ui.manage.append(row);
      }
    }
    // The PC's games (hundreds possible): cards are made once and reused by every render, and only
    // the first LAN_PAGE are shown until "もっと見る".
    const pcGames = lanGames();
    const pcHidden = !!ui.tabs && state.platform !== 'pc';
    for (const game of pcGames.slice(0, state.lanShown)) {
      const li = lanCard(game);
      li.hidden = pcHidden;
      ui.list.append(li);
    }
    if (pcGames.length > state.lanShown) {
      const li = el('li', 'game-card lan-more');
      li.hidden = pcHidden;
      li.append(button(`もっと見る（残り${pcGames.length - state.lanShown}本）`, () => { state.lanShown += LAN_PAGE; render(); }, false));
      ui.list.append(li);
    }
    // "最近プレイ": the game started last on this device, if its copy is still complete.
    let last = null;
    try { last = localStorage.getItem(LAST_KEY); } catch { /* storage unavailable */ }
    const recent = last && items.get(last);
    ui.recentWrap.hidden = !recent?.local?.complete;
    ui.recent.replaceChildren();
    if (recent?.local?.complete) {
      const card = el('div', 'recent-card');
      const play = button('起動', () => start(recent), false);
      play.disabled = !!state.downloading;
      card.title = recent.title;
      card.append(thumb(recent), el('div', 'game-name', themeOf(recent.title).short), el('span', 'chip', '端末に保存済み'), play);
      ui.recent.append(card);
    }
  }

  // "3DS | PC" switch: same filter for downloaded and not yet downloaded games; empty side says so.
  function renderTabs(items, lanCount = 0) {
    if (!ui.tabs) return;
    const counts = countByPlatform(items.values());
    counts.pc += lanCount;
    for (const b of ui.tabs.querySelectorAll('[data-platform]')) {
      const on = b.dataset.platform === state.platform;
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
      b.querySelector('.count').textContent = String(counts[b.dataset.platform]);
      b.setAttribute('aria-label', `${PLATFORM_LABELS[b.dataset.platform]} ${counts[b.dataset.platform]}本`);
    }
    ui.view?.setAttribute('data-platform', state.platform);
    ui.empty.textContent = EMPTY_TEXT[state.platform];
    ui.empty.hidden = (!items.size && !lanCount) || counts[state.platform] > 0;
  }
  function choose(platform, focus = false) {
    if (!PLATFORMS.includes(platform) || platform === state.platform) return;
    state.platform = platform;
    savePlatform(platform);
    render();
    if (focus) ui.tabs.querySelector(`[data-platform="${platform}"]`)?.focus();
  }
  if (ui.tabs) {
    ui.tabs.addEventListener('click', (event) => choose(event.target.closest('[data-platform]')?.dataset.platform));
    ui.tabs.addEventListener('keydown', (event) => {
      if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
      event.preventDefault();
      choose(PLATFORMS[(PLATFORMS.indexOf(state.platform) + 1) % PLATFORMS.length], true);
    });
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
    await removeCaches(); // unpacked RPG Maker MZ games (Cache Storage gb3ds-rpgmz-*)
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
    await removeCaches({ id: item.id }).catch(() => {});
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
          } else if (data.type === 'extract') {
            state.progress = `端末内に展開中 ${data.done}/${data.total || '…'}`;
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

  // One request to the download worker (unpack / reset an RPG Maker MZ item).
  function workerTask(message, onProgress = () => {}) {
    return new Promise((resolve, reject) => {
      const worker = new Worker(`./gaemboy3ds-cloud-worker.js?v=${version}`, { type: 'module' });
      const done = (fn, value) => { worker.terminate(); fn(value); };
      worker.onmessage = ({ data }) => {
        if (data.type === 'extract') onProgress(data);
        else if (data.type === 'complete') done(resolve);
        else if (data.type === 'failed') done(reject, new Error(data.message));
      };
      worker.onerror = (e) => done(reject, new Error(e.message || '処理が停止しました'));
      worker.postMessage(message);
    });
  }

  // RPG Maker MZ: unpacked into Cache Storage, played on rpgmz.html (served by offline-sw.js).
  async function startRpgmz(item) {
    const local = state.local.get(item.id);
    const base = new URL('./', location.href).href;
    let ready = await readyInfo(item.id, { base });
    if (!ready || (local?.sha256 && ready.sha256 !== local.sha256)) {
      if (!navigator.serviceWorker?.controller) throw new Error('オフライン用の準備が終わっていません。少し待ってから再読み込みしてください。');
      if (local?.extracted) {
        await workerTask({ type: 'reset', id: item.id });
        await refresh();
        throw new Error('端末内に展開したデータが消えていました。もう一度ダウンロードしてください。');
      }
      state.downloading = item.id;
      state.progress = '端末内に展開中…';
      render();
      try {
        await workerTask({ type: 'extract', id: item.id }, (d) => {
          state.progress = `端末内に展開中 ${d.done}/${d.total || '…'}`;
          const p = ui.list.querySelector('.cloud-progress');
          if (p) p.textContent = state.progress;
        });
      } finally {
        state.downloading = null;
        await refresh();
      }
      ready = await readyInfo(item.id, { base });
      if (!ready) throw new Error('展開に失敗しました。');
    }
    try { localStorage.setItem(LAST_KEY, item.id); } catch { /* display only */ }
    log(`[libreria] RPGツクールMZ ${item.id}`);
    location.href = `./rpgmz.html?id=${item.id}`;
  }

  async function start(item) {
    if ((item.kind || item.local?.kind || state.local.get(item.id)?.kind) === 'rpgmz') {
      return startRpgmz(item).catch((err) => notice(`起動できません: ${err.message || err}`, 'bad'));
    }
    try {
      const handle = await dir();
      const file = await (await handle.getFileHandle(`${item.id}.bin`)).getFile();
      if (file.size !== item.size) throw new Error('端末内のファイルの大きさが一致しません。削除してダウンロードし直してください。');
      log(`[libreria] avvio dalla copia locale ${item.fileName}`);
      try { localStorage.setItem(LAST_KEY, item.id); } catch { /* display only */ }
      boot(file, { name: item.fileName, title: themeOf(item.title).short, noMirror: true });
    } catch (err) {
      notice(`起動できません: ${err.message || err}`, 'bad');
    }
  }

  refresh();
  return { refresh };
}
