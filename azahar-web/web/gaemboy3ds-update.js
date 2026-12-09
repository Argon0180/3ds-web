// Safe switch to a new version of the offline cache (see offline-sw.js).
// 1. A new service worker precaches and waits → "更新があります" is shown (never an automatic reload).
// 2. "今すぐ更新": every other open tab is asked whether it is playing; if one is, the update stops.
// 3. If this tab is playing, saves are flushed first; a failed flush cancels the update.
// 4. Only then is skip-waiting sent. On controllerchange an idle tab reloads exactly once; a tab that
//    is playing never reloads by itself (it keeps getting its own version's files from the old cache).
import { BUILD } from './gaemboy3ds-version.js?v=26';

const CHANNEL = 'gb3ds-update';
const RELOAD_KEY = 'gb3ds-update-reload';
const short = (v) => (!v || v.startsWith('__') ? '開発版' : v.slice(0, 7));

export function initUpdates({ isPlaying, persistSaves, log = () => {} }) {
  const $ = (id) => document.getElementById(id);
  const banner = $('update-banner');
  const text = $('update-text');
  const apply = $('update-apply');
  const state = { registration: null, waiting: null, waitingVersion: '', activeVersion: '', applying: false, reloading: false };
  let controlled = !!navigator.serviceWorker?.controller;

  const versionLabel = () => `バージョン ${short(BUILD)}` +
    (state.activeVersion && state.activeVersion !== BUILD ? `（オフライン用キャッシュ ${short(state.activeVersion)}）` : '');
  const renderVersion = () => { for (const el of document.querySelectorAll('.version-info')) el.textContent = versionLabel(); };
  renderVersion();

  function show(message, kind = 'info', canApply = false) {
    banner.hidden = false;
    banner.className = kind;
    text.textContent = message;
    apply.hidden = !canApply;
    apply.disabled = state.applying;
  }

  function askVersion(sw) {
    return new Promise((resolve) => {
      if (!sw) return resolve('');
      const channel = new MessageChannel();
      const timer = setTimeout(() => resolve(''), 2000);
      channel.port1.onmessage = ({ data }) => { clearTimeout(timer); resolve(data?.version || ''); };
      sw.postMessage({ type: 'version' }, [channel.port2]);
    });
  }

  async function offer(worker) {
    state.waiting = worker;
    state.waitingVersion = await askVersion(worker);
    log(`[update] nuova versione pronta: ${short(state.waitingVersion)}`);
    show(`更新があります（${short(BUILD)} → ${short(state.waitingVersion)}）。` +
      (isPlaying() ? 'ゲームを終えてから更新するか、「今すぐ更新」でセーブを保存してから切り替えます。' : '「今すぐ更新」で切り替えます。'),
      'info', true);
  }

  function watch(registration) {
    state.registration = registration;
    if (registration.waiting && navigator.serviceWorker.controller) offer(registration.waiting);
    registration.addEventListener('updatefound', () => {
      const worker = registration.installing;
      if (!worker) return;
      worker.addEventListener('statechange', () => {
        if (worker.state === 'installed' && navigator.serviceWorker.controller) offer(worker);
        if (worker.state === 'redundant' && state.waiting !== worker && !state.applying) {
          log('[update] preparazione della nuova versione fallita');
        }
      });
    });
  }

  // ---- other tabs: answer "are you playing?" and reload after a switch they did not start.
  const channel = 'BroadcastChannel' in self ? new BroadcastChannel(CHANNEL) : null;
  const tabId = Math.random().toString(36).slice(2);
  if (channel) {
    channel.onmessage = ({ data }) => {
      if (data?.type === 'query' && data.from !== tabId) {
        channel.postMessage({ type: 'answer', to: data.from, from: tabId, playing: isPlaying(), build: BUILD });
      }
    };
  }
  function otherTabsPlaying() {
    return new Promise((resolve) => {
      if (!channel) return resolve(0);
      const query = new BroadcastChannel(CHANNEL);
      let playing = 0;
      query.onmessage = ({ data }) => { if (data?.type === 'answer' && data.to === tabId && data.playing) playing++; };
      query.postMessage({ type: 'query', from: tabId });
      setTimeout(() => { query.close(); resolve(playing); }, 800);
    });
  }

  async function applyUpdate() {
    if (state.applying || !state.waiting) return;
    state.applying = true;
    apply.disabled = true;
    try {
      if (!navigator.serviceWorker.controller) throw new Error('この画面はオフライン用キャッシュの管理下にありません。');
      const others = await otherTabsPlaying();
      if (others) throw new Error(`別のタブ（${others}個）でゲームを実行中です。そのタブでゲームを終了してから更新してください。`);
      if (isPlaying()) {
        if (!confirm('ゲームを終了して新しい版に切り替えます。ブラウザー内のセーブを保存してから再読み込みします。' +
          'ゲーム内でセーブしていない進行は失われます。続けますか？')) throw Object.assign(new Error('取り消しました。'), { quiet: true });
        show('セーブを保存しています…', 'info');
        try {
          await persistSaves();
        } catch (err) {
          throw new Error(`セーブを保存できなかったため、更新を中止しました: ${err.message || err}`);
        }
      }
      if (!state.waiting || state.waiting.state === 'redundant') throw new Error('新しい版の準備が失われました。ページを開き直してください。');
      sessionStorage.setItem(RELOAD_KEY, state.waitingVersion || 'pending');
      show('新しい版に切り替えています…', 'info');
      state.waiting.postMessage({ type: 'skip-waiting' });
      setTimeout(() => {
        if (!state.reloading) {
          state.applying = false;
          show('切り替えが完了しませんでした。アプリを閉じて開き直してください。', 'bad', true);
        }
      }, 10000);
    } catch (err) {
      state.applying = false;
      sessionStorage.removeItem(RELOAD_KEY);
      show(err.message || String(err), err.quiet ? 'info' : 'bad', true);
    }
  }
  apply.onclick = applyUpdate;
  $('update-later').onclick = () => { banner.hidden = true; };

  async function check(manual = false) {
    const registration = state.registration || (await navigator.serviceWorker?.getRegistration());
    if (!registration) {
      if (manual) show('オフライン用キャッシュが未登録です。通信できる状態でページを開いてください。', 'bad');
      return;
    }
    try {
      await registration.update();
      if (manual && !registration.waiting && !registration.installing) show(`最新版です（${short(BUILD)}）。`, 'good');
      if (manual && registration.installing) show('新しい版をダウンロードしています…', 'info');
    } catch {
      if (manual) show('更新を確認できませんでした（オフライン）。通信できるときに再度確認してください。', 'bad');
    }
  }
  for (const button of document.querySelectorAll('.update-check')) button.onclick = () => check(true);

  if (!('serviceWorker' in navigator)) return { check };
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!controlled) { controlled = true; return; } // first install: nothing to reload
    askVersion(navigator.serviceWorker.controller).then((v) => { state.activeVersion = v; renderVersion(); });
    if (state.reloading) return;
    // The tab that asked for the update has already flushed its saves: it reloads even while playing.
    if (isPlaying() && !state.applying) {
      show('新しい版が有効になりました。いまのゲームはそのまま続けられます。終了後にページを開き直すと新しい版になります。', 'info');
      return;
    }
    state.reloading = true;
    location.reload();
  });
  const pending = sessionStorage.getItem(RELOAD_KEY);
  if (pending) {
    sessionStorage.removeItem(RELOAD_KEY);
    if (pending === BUILD || pending === 'pending') show(`新しい版に更新しました（${short(BUILD)}）。`, 'good');
    else show(`更新後の版（${short(BUILD)}）が予定（${short(pending)}）と異なります。アプリを開き直してください。`, 'bad');
  }
  navigator.serviceWorker.getRegistration().then((registration) => {
    if (!registration) return;
    watch(registration);
    askVersion(navigator.serviceWorker.controller).then((v) => { state.activeVersion = v; renderVersion(); });
  });
  // Look for updates when the app comes back to the foreground (home screen apps rarely reload).
  document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
  addEventListener('online', () => check());
  setInterval(() => check(), 30 * 60 * 1000);
  return { check };
}
