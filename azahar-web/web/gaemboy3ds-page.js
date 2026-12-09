import { parseBackup } from './parse-backup.js?v=26';
import { initUpdates } from './gaemboy3ds-update.js?v=26';
import { initCloudLibrary } from './gaemboy3ds-cloud.js?v=26';
let stagedBackup = null;
// Page side of the GAEMBOY 3DS web POC. The emulator runs in gaemboy3ds-worker.js (+ its pthreads);
// this page draws frames and writes input through the SharedState struct exported by
// gaemboy3ds_web.cpp (offsets below must match it), and plays audio through an AudioWorklet.
const OFF = {
  status: 0, frameSeq: 4, fbWidth: 8, fbHeight: 12, fbPtr: 16, throttle: 20, buttons: 24,
  pointerX: 28, pointerY: 32, pointerDown: 36, analogLX: 40, analogLY: 44, framesTotal: 48,
  audioFrames: 52, lastFrameMs: 56, avgFrameMs: 60, emuFps: 64, loadMs: 68, messageSeq: 72,
  message: 76, analogRX: 332, analogRY: 336, audioRingPtr: 340, audioRingFrames: 344,
  audioWrite: 348, audioRead: 352, audioDropped: 356,
};
import {
  forgetRootHandle, gamesFromFileList, loadRootHandle, metadataOf, openGame, saveRootHandle, scanDirectoryHandle,
} from './gaemboy3ds-library.js?v=26';
import { bindTouchControls, mergeTouchControls } from './gaemboy3ds-touch.js?v=26';
import { createAudioController, describeAudio } from './gaemboy3ds-audio.js?v=26';
import { initLayoutEditor } from './gaemboy3ds-layout.js?v=26';

const STATE_SIZE = 360;
const STATUS = ['起動中', '読込中…', '実行中', 'エラー'];
const NATIVE_FPS = 59.83;
const AUDIO_HZ = 32728;
// libretro joypad ids: B0 Y1 Select2 Start3 Up4 Down5 Left6 Right7 A8 X9 L10 R11 ZL12 ZR13 Home14
const KEYMAP = {
  ArrowUp: 4, ArrowDown: 5, ArrowLeft: 6, ArrowRight: 7, KeyX: 8, KeyZ: 0, KeyS: 9, KeyA: 1,
  KeyQ: 10, KeyW: 11, KeyE: 12, KeyR: 13, Enter: 3, Backspace: 2,
};
// Analog sticks on the keyboard (libretro analog: Y grows downwards).
const STICK_KEYS = {
  KeyJ: ['analogLX', -1], KeyL: ['analogLX', 1], KeyI: ['analogLY', -1], KeyK: ['analogLY', 1],
  KeyF: ['analogRX', -1], KeyH: ['analogRX', 1], KeyT: ['analogRY', -1], KeyG: ['analogRY', 1],
};
// Standard Gamepad API layout mapped by position, Nintendo style (bottom = B, right = A, ...).
const PAD_BUTTONS = { 0: 0, 1: 8, 2: 1, 3: 9, 4: 10, 5: 11, 6: 12, 7: 13, 8: 2, 9: 3, 12: 4, 13: 5, 14: 6, 15: 7, 16: 14 };
const PAD_DEADZONE = 0.15;

const $ = (id) => document.getElementById(id);
const canvas = $('screen');
const gameMenu = $('game-menu');
// The pad below the screens and the L/ZL/R/ZR buttons beside the bottom screen are two touch roots
// with the same pointer handling (gaemboy3ds-touch.js); their states are merged every frame.
const touchControls = mergeTouchControls(bindTouchControls($('touch-controls')), bindTouchControls($('shoulder-controls')));
// "ボタン配置を調整": while active, the editor takes every pointer event of the play screen and no
// input reaches the game (see gaemboy3ds-layout.js).
const layoutEditor = initLayoutEditor({
  onEnter: () => { resetInput(); refreshFeatureControls(); },
  onExit: () => { resetInput(); refreshFeatureControls(); canvas.focus({ preventScroll: true }); },
  onOptions: () => resetInput(),
});
// 十字 ⇄ パッド (shown only when the D-pad and the left slide pad are combined): switches what the
// D-pad's place shows. Whatever direction or tilt was held there is released first, so nothing
// stays pressed; other buttons held by other fingers are kept.
$('pad-toggle').addEventListener('pointerdown', (e) => {
  if (layoutEditor.active || $('touch-controls').disabled) return;
  e.preventDefault();
  const deck = $('touch-controls');
  touchControls.releaseWithin(deck.querySelector('.dpad'), deck.querySelector('[data-stick="left"]'));
  layoutEditor.togglePad();
});
function setTouchDisabled(disabled) {
  $('touch-controls').disabled = $('shoulder-controls').disabled = disabled;
}
const urlParams = new URLSearchParams(location.search);
// WebGL2 (GPU) everywhere, Safari included; ?sw forces the much slower software renderer.
const useSw = urlParams.has('sw');
const ctx = useSw ? canvas.getContext('2d') : null;
const logEl = $('log');
const bench = { startedAt: 0, frames: [] };
window.__gb3ds = bench;

// The log panel keeps the last lines only and is re-rendered at most twice a second.
const LOG_KEEP = 400;
const logLines = [];
// Larger history kept only for the "Scarica log" export (freeze reports).
const LOG_EXPORT_KEEP = 20000;
const logHistory = [];
let logDirty = false;
let logTotal = 0;
let logRate = { t: performance.now(), total: 0, perSec: 0 };
function log(line) {
  logHistory.push(`${(performance.now() / 1000).toFixed(3)} ${line}`);
  if (logHistory.length > LOG_EXPORT_KEEP) logHistory.splice(0, logHistory.length - LOG_EXPORT_KEEP);
  logLines.push(line);
  if (logLines.length > LOG_KEEP) logLines.splice(0, logLines.length - LOG_KEEP);
  logDirty = true;
}
setInterval(() => {
  if (!logDirty) return;
  logDirty = false;
  logEl.textContent = logLines.join('\n');
  logEl.scrollTop = logEl.scrollHeight;
}, 500);
// Italian hints for the core messages a user hits with real game dumps.
const HINTS = [
  [/encrypted/i, 'ゲームが暗号化されています。Azaharでは、自分のカードから復号して吸い出したデータ（例: GodMode9 の「Decrypt」）が必要です。'],
  [/obtain loader|not supported|invalid format/i, '対応していない形式です。復号済みの .3ds/.cci/.cxi/.app か、自作ソフトの .3dsx を使ってください（.cia は先にインストールが必要です）。'],
  [/GBA Virtual Console/i, 'GBAのバーチャルコンソールのソフトはAzaharでは動きません。'],
  [/system archive/i, 'このゲームには、含まれていない3DS本体のシステムファイルが必要です。'],
  [/ROM metadata/i, '3DSのゲームとして読めないファイルです（破損、途中で切れている、または別の機種のファイル）。'],
  [/contesto WebGL2/i, 'WebGLを作成できません。GPUのリセットが続くと、ブラウザーがWebGLを一時的に禁止することがあります。' +
    'ブラウザーのウィンドウをすべて閉じて起動し直してから試してください。'],
];

// Per-game GPU safe mode: a game whose WebGL context was lost is booted next time with the
// PICA vertex shader emulated on the CPU (citra_use_hw_shader=disabled) instead of a large
// generated GLSL vertex shader. ?hwshader=0 forces it, ?hwshader=1 ignores the saved choice.
const GPU_SAFE_KEY = 'gb3ds-gpu-safe-v1';
const gameId = (file) => `${file.name}|${file.size}`;
function gpuSafeGames() {
  try { return JSON.parse(localStorage.getItem(GPU_SAFE_KEY) || '{}') || {}; } catch { return {}; }
}
function markGpuSafe(file, reason) {
  const games = gpuSafeGames();
  games[gameId(file)] = { since: new Date().toISOString(), reason };
  try { localStorage.setItem(GPU_SAFE_KEY, JSON.stringify(games)); return true; } catch { return false; }
}
function clearGpuSafe(file) {
  const games = gpuSafeGames();
  delete games[gameId(file)];
  try { localStorage.setItem(GPU_SAFE_KEY, JSON.stringify(games)); return true; } catch { return false; }
}
// iOS frees the WebGL context of a page that stays in the background (another app in front, the
// screen locked). That is not a GPU fault of the game, so it must not switch the game to safe
// mode. The loss can be reported while hidden or right after coming back, hence the grace time.
const BACKGROUND_GRACE_MS = 5000;
const pageVisibility = { hiddenAt: document.hidden ? 0 : -1, shownAt: -1 };
document.addEventListener('visibilitychange', () => {
  if (document.hidden) pageVisibility.hiddenAt = performance.now();
  else pageVisibility.shownAt = performance.now();
});
addEventListener('pagehide', () => { pageVisibility.hiddenAt = performance.now(); });
addEventListener('pageshow', () => { if (!document.hidden) pageVisibility.shownAt = performance.now(); });
function lostInBackground(state, hidden, now) {
  if (hidden) return true;
  return state.hiddenAt >= 0 && state.shownAt >= state.hiddenAt && now - state.shownAt < BACKGROUND_GRACE_MS;
}
let bootedFile = null;
let bootedSafe = false;
function notice(text, kind = 'info') {
  const hint = HINTS.find(([re]) => re.test(text));
  if (hint) text = `${text} — ${hint[1]}`;
  $('notice').hidden = false;
  $('notice').className = kind;
  $('notice').textContent = text;
  if (gameMenu.open && kind === 'bad') $('menu-status').textContent = text;
}

if (useSw) {
  notice(`?sw によりソフトウェア描画（CPU）で動かしています。重い3Dゲームはかなり遅くなります。通常のGPU描画（WebGL2）は ${location.origin}${location.pathname} を開いてください。`, 'bad');
}
if (!crossOriginIsolated) {
  notice('このページはクロスオリジン分離されていません（COOP/COEPヘッダーが必要）。エミュレーターのスレッドを起動できません。ページを開き直してください。', 'bad');
}

let worker = null;
let memory = null;
let base = 0;
let cameraBuffer = 0;
let storageAvailable = false;
let featureBusy = false;
let mediaBusy = false;
let slots = [];
let nextRequestId = 1;
const pendingRequests = new Map();
const i32 = () => new Int32Array(memory.buffer);
const f32 = () => new Float32Array(memory.buffer);
const u8 = () => new Uint8Array(memory.buffer);
const readI = (k) => Atomics.load(i32(), (base + OFF[k]) >> 2);
const writeI = (k, v) => Atomics.store(i32(), (base + OFF[k]) >> 2, v);
const readF = (k) => f32()[(base + OFF[k]) >> 2];

function featureMessage(message, error = false) {
  $('feature-status').textContent = message;
  $('feature-status').className = error ? 'bad' : 'good';
  if (error) log(`[funzioni] ${message}`);
}

function refreshFeatureControls() {
  const running = !!memory && readI('status') === 2;
  setTouchDisabled(!layoutEditor.active && (!running || gameMenu.open));
  $('back-library').disabled = $('leave-game').disabled = featureBusy || mediaBusy;
  $('storage-actions').disabled = $('save-actions').disabled = $('cheat-actions').disabled = !running || !storageAvailable || featureBusy;
  $('media-actions').disabled = !running || mediaBusy;
  const selected = slots.find((slot) => slot.slot === Number($('state-slot').value));
  $('state-save').disabled = !selected;
  $('state-load').disabled = $('state-delete').disabled = !selected?.exists;
  $('camera-facing').disabled = !!cameraStream;
}

function requestCommand(action, data = {}) {
  return new Promise((resolve, reject) => {
    const id = nextRequestId++;
    pendingRequests.set(id, { resolve, reject });
    try {
      worker.postMessage({ type: 'command', id, action, ...data });
    } catch (err) {
      pendingRequests.delete(id);
      reject(err);
    }
  });
}

function failRequests(message) {
  for (const { reject } of pendingRequests.values()) reject(new Error(message));
  pendingRequests.clear();
}

function renderSlots(items) {
  slots = items;
  for (const slot of items) {
    const option = $('state-slot').querySelector(`option[value="${slot.slot}"]`);
    option.textContent = slot.exists
      ? `スロット${slot.slot} — ${new Date(slot.modified).toLocaleString('ja-JP')}`
      : `スロット${slot.slot} — 空き`;
  }
  refreshFeatureControls();
}

function renderCheats(items) {
  const list = $('cheat-list');
  list.replaceChildren();
  for (const [index, cheat] of items.entries()) {
    const item = document.createElement('div');
    item.className = 'cheat-item';
    const label = document.createElement('label');
    const enabled = document.createElement('input');
    enabled.type = 'checkbox';
    enabled.checked = cheat.enabled;
    enabled.addEventListener('change', async () => {
      const result = await performFeature('toggle-cheat', { index, enabled: enabled.checked }, 'チートを更新しました。');
      if (!result) enabled.checked = cheat.enabled;
    });
    label.append(enabled, document.createTextNode(cheat.name));
    const code = document.createElement('pre');
    code.textContent = cheat.code;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'alt';
    remove.textContent = '削除';
    remove.addEventListener('click', () => {
      if (confirm(`チート「${cheat.name}」を削除しますか？`)) {
        performFeature('delete-cheat', { index }, 'チートを削除しました。');
      }
    });
    item.append(label, code, remove);
    list.append(item);
  }
}

async function performFeature(action, data = {}, success = '') {
  featureBusy = true;
  refreshFeatureControls();
  try {
    const result = await requestCommand(action, data);
    if (result.slots) renderSlots(result.slots);
    if (result.cheats) renderCheats(result.cheats);
    if (success) featureMessage(success);
    return result;
  } catch (err) {
    let message = err.message || String(err);
    const refresh = action === 'save-state' || action === 'delete-state' ? 'slots' :
      action === 'add-cheat' || action === 'toggle-cheat' || action === 'delete-cheat' ? 'cheats' : null;
    if (refresh) {
      try {
        const current = await requestCommand(refresh);
        if (current.slots) renderSlots(current.slots);
        if (current.cheats) renderCheats(current.cheats);
      } catch (refreshError) {
        message += ` 一覧を更新できません: ${refreshError.message || refreshError}`;
      }
    }
    featureMessage(message, true);
    return null;
  } finally {
    featureBusy = false;
    refreshFeatureControls();
  }
}

async function initializeFeatures() {
  await performFeature('slots');
  await performFeature('cheats');
}

// ---------------------------------------------------------------- audio
// The AudioContext, its diagnostics and the iOS fixes live in createAudioController
// (gaemboy3ds-audio.js). ?audiofix=0 turns the fixes off to compare on the same device.
let audioOn = true;
const audio = createAudioController({
  fix: urlParams.get('audiofix') !== '0',
  moduleUrl: './gaemboy3ds-audio.js?v=26',
  log,
  onChange: () => { audioDirty = true; },
});
let audioDirty = true;
// Must be called synchronously from the user gesture: it creates and resumes the context there.
function ensureAudio(trigger = '操作') {
  audio.unlock(trigger);
}
function initAudio() {
  if (!memory) return;
  audio.attach({
    type: 'init', buffer: memory.buffer, state: base, srcRate: AUDIO_HZ,
    ringPtr: readI('audioRingPtr'), ringFrames: readI('audioRingFrames'),
  });
  const c = audio.context;
  if (c && c.state !== 'running' && !audio.hidden) audio.resume('ゲーム準備完了');
}
function renderAudioStats() {
  audioDirty = false;
  const s = describeAudio(audio.snapshot());
  $('s-audio-ctx').textContent = s.context;
  $('s-audio-ctx').className = /^running/.test(s.context) ? 'good' : /失敗|未作成/.test(s.context) ? 'bad' : 'mid';
  $('s-audio-history').textContent = s.history;
  $('s-audio-resume').textContent = s.resumes;
  $('s-audio-suspend').textContent = s.suspends;
  $('s-audio-session').textContent = s.session;
  $('s-audio-worklet').textContent = s.worklet;
}
setInterval(() => { if (audioDirty) renderAudioStats(); }, 500);

// ---------------------------------------------------------------- boot
// opts.name: file name to use instead of file.name (library copies are stored as <id>.bin);
// opts.noMirror: the file already is a local OPFS copy, do not mirror it again.
function boot(file, opts = {}) {
  if (worker) return;
  const name = opts.name || file.name;
  if (/\.cia$/i.test(name)) { notice('CIAの直接インストールは未対応です。対応済みとは扱いません。', 'bad'); return; }
  // The private library calls boot() after awaits: no gesture left, but creating the context here
  // lets the next tap resume it (with the fix the first tap anywhere has usually created it).
  if (audio.fix) audio.unlock('ゲーム起動');
  for (const id of ['demo', 'demo3d']) $(id).disabled = true;
  $('pick').disabled = true;
  if ($('home-menu').open) $('home-menu').close();
  $('rom-info').textContent = `${name} · ${(file.size / 1048576).toFixed(1)} MB · 端末内で読み込み（アップロードなし）`;
  log(`Avvio ${name} (${(file.size / 1048576).toFixed(1)} MB)…`);
  const t0 = performance.now();
  worker = new Worker('./gaemboy3ds-worker.js?v=26', { type: 'module' });
  $('selection-view').hidden = true;
  $('game-view').hidden = false;
  document.body.classList.add('playing');
  layoutEditor.apply();
  $('game-title').textContent = opts.title || name.replace(/\.(3ds|cci|cxi|app|3dsx|elf|axf)$/i, '');
  $('notice').hidden = true;
  $('game-status').textContent = '読込中…';
  canvas.focus({ preventScroll: true });
  window.scrollTo(0, 0);
  renderLibrary();
  worker.onerror = (e) => {
    stopEmulation(`内部エラー: ${e.message || '不明'}`);
    const msg = `${e.message || '不明なエラー'} (${e.filename || '?'}:${e.lineno || '?'})`;
    log(`[worker] ${msg}`);
    $('game-status').textContent = 'エラー: メニューからゲームを変更してください。';
    resetInput();
    setTouchDisabled(true);
    notice(`エミュレーターの処理が止まりました: ${msg}`, 'bad');
    failRequests(`処理が止まりました: ${msg}`);
  };
  worker.onmessageerror = () => {
    log('[worker] messaggio non deserializzabile');
    failRequests('エミュレーターの応答を読めません。');
  };
  worker.onmessage = ({ data }) => {
    switch (data.type) {
      case 'logs':
        for (const line of data.lines) log(line);
        if (data.dropped) log(`… ${data.dropped} righe di log omesse`);
        logTotal = data.total;
        break;
      case 'error':
        $('game-status').textContent = '読み込めませんでした。メニューからゲームを変更してください。';
        notice(`エミュレーターの読み込みでエラーが発生しました: ${data.message}`, 'bad');
        log(`[errore] ${data.message}`);
        failRequests(data.message);
        break;
      case 'warning':
        featureMessage(data.message, true);
        break;
      case 'gpu-lost':
        stopEmulation('GPU');
        log(`[gpu] emulazione fermata: ${data.detail}`);
        if (lostInBackground(pageVisibility, document.hidden, performance.now())) {
          log('[gpu] contesto perso con la pagina in background: nessuna modalità sicura');
          notice('別のアプリに移っている間に、iPhoneがゲーム画面の描画（GPU）を解放したため、エミュレーションを停止しました。' +
            'ゲームの不具合ではないので、安全モードにはしません。ブラウザー内のセーブは停止時に保存を試みています。' +
            'メニューの「ゲームを変更」から、同じゲームを起動し直してください。', 'bad');
        } else if (!bootedSafe && bootedFile && markGpuSafe(bootedFile, data.detail)) {
          log('[gpu] al prossimo avvio questo gioco userà la modalità sicura');
          notice('GPUの描画が失われたため、エミュレーションを停止しました（WebGLコンテキスト喪失）。' +
            'ブラウザー内のセーブは停止時に保存を試みています。次回このゲームは安全モード（頂点シェーダーをCPUで処理）で' +
            '起動します。ページを再読み込みしてから同じゲームを選んでください。', 'bad');
        } else {
          notice('GPUの描画が失われたため、エミュレーションを停止しました（WebGLコンテキスト喪失）' +
            (bootedSafe ? '。安全モードでも停止しました' : '') + '。ブラウザー内のセーブは停止時に保存を試みています。' +
            'ブラウザーを再起動してから試し、繰り返す場合は「詳細情報」→「ログを書き出す」で記録してください。', 'bad');
        }
        break;
      case 'fatal':
        stopEmulation(data.detail);
        notice(`エミュレーターで内部エラーが発生し、停止しました: ${data.detail}。` +
          'ページを再読み込みしてください。「詳細情報」→「ログを書き出す」で記録できます。', 'bad');
        break;
      case 'response': {
        const request = pendingRequests.get(data.id);
        if (!request) break;
        pendingRequests.delete(data.id);
        if (data.ok) request.resolve(data.result);
        else request.reject(new Error(data.error));
        break;
      }
      case 'perf':
        onPerf(data);
        break;
      case 'saved':
        $('s-saves').textContent = data.ok ? `保存済み ${new Date().toLocaleTimeString('ja-JP')}` : `エラー: ${data.error}`;
        if (!data.ok) notice(`ブラウザー内にセーブを保存できません: ${data.error}`, 'bad');
        break;
      case 'ready':
        memory = data.memory;
        base = data.state;
        cameraBuffer = data.cameraBuffer;
        if (data.stateSize !== STATE_SIZE) {
          notice(`共有データの大きさが一致しません（${data.stateSize} B、期待値 ${STATE_SIZE}）。ビルドをやり直す必要があります。`, 'bad');
          return;
        }
        log(`Modulo WASM pronto in ${(performance.now() - t0).toFixed(0)} ms`);
        bench.startedAt = performance.now();
        for (const id of ['throttle', 'audio', 'save']) $(id).disabled = false;
        storageAvailable = !data.storageError;
        if (data.storageError) featureMessage(`セーブ領域を使用できません: ${data.storageError}`, true);
        refreshFeatureControls();
        if (storageAvailable && readI('status') === 2) initializeFeatures();
        initAudio();
        requestAnimationFrame(frame);
        setInterval(updateStats, 250);
        break;
      default:
        break;
    }
  };
  // ?args=a,b passes extra argv to the frontend (e.g. --io-selftest for large-file diagnostics).
  const extraArgs = (new URLSearchParams(location.search).get('args') || '').split(',').filter(Boolean);
  if (useSw) extraArgs.push('--sw');
  // ?cpu=NN underclocks the emulated CPU (Citra's classic fix for CPU-bound heavy games).
  const cpuClock = parseInt(new URLSearchParams(location.search).get('cpu'), 10);
  if (cpuClock >= 25 && cpuClock <= 400) {
    extraArgs.push(`--opt=citra_cpu_clock_percentage=${cpuClock}`);
    log(`[gaemboy] clock CPU emulata al ${cpuClock}%`);
  }
  // ?stream=ring restores the old ring-buffer upload path (default: orphan every upload).
  if (new URLSearchParams(location.search).get('stream') === 'ring') extraArgs.push('--stream=ring');
  // ?shaders=sync disables background shader linking (default: async, draws skipped until ready).
  if (new URLSearchParams(location.search).get('shaders') === 'sync') extraArgs.push('--shaders=sync');
  const hwParam = new URLSearchParams(location.search).get('hwshader');
  bootedFile = { name, size: file.size };
  bootedSafe = !useSw && (hwParam === '0' || (hwParam !== '1' && !!gpuSafeGames()[gameId(bootedFile)]));
  if (bootedSafe) {
    extraArgs.push('--opt=citra_use_hw_shader=disabled');
    log('[gpu] modalità sicura: shader dei vertici emulati sulla CPU (citra_use_hw_shader=disabled)');
    notice('前回GPUが停止したため、このゲームは安全モード（頂点シェーダーをCPUで処理）で起動しました。', 'info');
    const safeFile = bootedFile;
    const box = $('notice');
    const back = document.createElement('button');
    back.type = 'button';
    back.className = 'notice-action';
    back.textContent = '通常モードに戻す';
    back.onclick = () => {
      clearGpuSafe(safeFile);
      log('[gpu] modalità sicura rimossa dall’utente');
      notice('通常モードに戻しました。次にこのゲームを起動したときから通常モードになります（今の起動は安全モードのままです）。', 'info');
      setTimeout(() => { if (/通常モードに戻しました/.test(box.textContent)) box.hidden = true; }, 6000);
    };
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'notice-action';
    close.textContent = '閉じる';
    close.onclick = () => { box.hidden = true; };
    box.append(' ', back, ' ', close);
  }
  let offscreen = null;
  if (!useSw && canvas.transferControlToOffscreen) {
    try {
      offscreen = canvas.transferControlToOffscreen();
    } catch (err) {
      log(`[video] OffscreenCanvas non disponibile, uso software: ${err.message}`);
    }
  }
  // Ask to keep site storage (saves and the local ROM copy) from being evicted under pressure.
  navigator.storage?.persist?.().catch(() => {});
  if (offscreen) {
    worker.postMessage({ type: 'boot', file, name, noMirror: !!opts.noMirror, backup: stagedBackup, extraArgs, canvas: offscreen }, [offscreen]);
  } else {
    if (!extraArgs.includes('--sw')) extraArgs.push('--sw');
    worker.postMessage({ type: 'boot', file, name, noMirror: !!opts.noMirror, backup: stagedBackup, extraArgs });
  }
}

// ---------------------------------------------------------------- video + input loop
let lastSeq = 0;
let lastMsgSeq = 0;
let image = null;
let keyButtons = 0;
const keySticks = new Set();
let padName = '';

function readGamepad() {
  const pads = navigator.getGamepads ? navigator.getGamepads() : [];
  const pad = [...pads].find((p) => p && p.connected);
  if (!pad) {
    padName = '';
    return { buttons: 0, axes: [0, 0, 0, 0] };
  }
  padName = pad.id;
  let buttons = 0;
  for (const [idx, id] of Object.entries(PAD_BUTTONS)) {
    const b = pad.buttons[idx];
    if (b && (b.pressed || b.value > 0.5)) buttons |= 1 << id;
  }
  const axes = [0, 1, 2, 3].map((i) => {
    const v = pad.axes[i] || 0;
    return Math.abs(v) < PAD_DEADZONE ? 0 : v;
  });
  return { buttons, axes };
}

function frame() {
  const acceptingInput = !gameMenu.open && !layoutEditor.active && !document.hidden && readI('status') === 2;
  const pad = acceptingInput ? readGamepad() : { buttons: 0, axes: [0, 0, 0, 0] };
  const touch = touchControls.read();
  writeI('buttons', acceptingInput ? keyButtons | pad.buttons | touch.buttons : 0);
  const key = { analogLX: 0, analogLY: 0, analogRX: 0, analogRY: 0 };
  for (const code of keySticks) {
    const [axis, dir] = STICK_KEYS[code];
    key[axis] += dir;
  }
  const axis = (k, index) => writeI(k, acceptingInput
    ? Math.round(Math.max(-1, Math.min(1, key[k] || touch.axes[index] || pad.axes[index])) * 0x7fff) : 0);
  axis('analogLX', 0);
  axis('analogLY', 1);
  axis('analogRX', 2);
  axis('analogRY', 3);

  // video (in WebGL2 mode the worker draws directly onto the OffscreenCanvas)
  if (ctx) {
    const seq = readI('frameSeq');
    if (seq !== lastSeq) {
      lastSeq = seq;
      const w = readI('fbWidth');
      const h = readI('fbHeight');
      const ptr = readI('fbPtr');
      if (w > 0 && h > 0) {
        if (!image || image.width !== w || image.height !== h) {
          canvas.width = w;
          canvas.height = h;
          image = new ImageData(w, h);
        }
        image.data.set(u8().subarray(ptr, ptr + w * h * 4));
        ctx.putImageData(image, 0, 0);
      }
    }
  }
  requestAnimationFrame(frame);
}

function updateStats() {
  const status = readI('status');
  refreshFeatureControls();
  const frames = readI('framesTotal');
  const fps = readF('emuFps');
  const avgMs = readF('avgFrameMs');
  const audio = readI('audioFrames');
  const elapsed = (performance.now() - bench.startedAt) / 1000;
  const now = performance.now();
  if (frames !== frameClock.frames) { frameClock.frames = frames; frameClock.at = now; }
  // emuFps is the core's last measurement: once frames stop it is stale, so do not show it.
  const live = !stopped && status === 2 && now - frameClock.at < 1500;
  const speed = live ? (100 * fps) / NATIVE_FPS : 0;
  const buffered = (readI('audioWrite') - readI('audioRead')) >>> 0;
  $('s-status').textContent = stopped ? `停止 (${stopped})` : (STATUS[status] ?? status);
  $('game-status').textContent = stopped ? '停止しました。ページを再読み込みしてください。'
    : status === 2 ? (!live && frames > 0 ? '応答なし（フレーム停止中）' : romCopyPct != null && romCopyPct < 100 ? `初回のみ: ゲームを端末内にコピー中 ${romCopyPct}%` : '')
    : status === 3 ? 'エラー: メニューからゲームを変更してください。' : '読込中…';
  $('s-renderer').textContent = ctx ? 'ソフトウェア（CPU）' : 'WebGL2（GPU）';
  $('s-status').className = stopped || status === 3 ? 'bad' : status === 2 ? 'good' : 'mid';
  $('s-load').textContent = readF('loadMs') ? `${readF('loadMs').toFixed(0)} ms` : '—';
  $('s-frames').textContent = frames;
  $('s-fps').textContent = live ? fps.toFixed(1) : '— (停止中)';
  $('s-speed').textContent = live ? `${speed.toFixed(0)}%` : '—';
  $('s-speed').className = speed >= 95 ? 'good' : speed >= 60 ? 'mid' : 'bad';
  $('s-ms').textContent = live ? `${avgMs.toFixed(1)} ms（目安 16.7）` : '—';
  $('s-audio').textContent = audio
    ? `${(audio / AUDIO_HZ).toFixed(1)} 秒 · バッファ ${((1000 * buffered) / AUDIO_HZ).toFixed(0)} ms${audioOn ? '' : ' · 消音'}`
    : `音声データなし${audioOn ? '' : ' · 消音'}`;
  $('s-input').textContent = padName ? `キーボード + ${padName.slice(0, 28)}` : 'キーボード + タッチ';
  $('s-mem').textContent = `${navigator.hardwareConcurrency} コア · ${(memory.buffer.byteLength / 1048576).toFixed(0)} MB`;
  if (now - logRate.t >= 2000) {
    logRate = { t: now, total: logTotal, perSec: ((logTotal - logRate.total) * 1000) / (now - logRate.t) };
  }
  $('s-log').textContent = `${logRate.perSec.toFixed(0)} 行/秒`;
  $('s-log').className = logRate.perSec > 50 ? 'mid' : '';
  const msgSeq = readI('messageSeq');
  if (msgSeq !== lastMsgSeq) {
    lastMsgSeq = msgSeq;
    const bytes = u8().slice(base + OFF.message, base + OFF.message + 256);
    const msg = new TextDecoder().decode(bytes.subarray(0, bytes.indexOf(0)));
    log(`[core] ${msg}`);
    notice(msg, status === 3 || /encrypt|fail|error|unable|not supported/i.test(msg) ? 'bad' : 'info');
  }
  if (status === 3 && $('notice').hidden) notice('ゲームファイルを読み込めませんでした（メニュー →「詳細情報」でログを確認できます）。', 'bad');
  bench.frames.push({ t: elapsed, frames, fps: live ? fps : 0, avgMs, audioSeconds: audio / AUDIO_HZ, status, live, stopped });
  if (bench.frames.length > 4000) bench.frames.splice(0, bench.frames.length - 4000);
  checkFreeze(status, frames, now);
}

// Set once the worker reports a fatal error or a lost GPU context: emulation cannot resume in
// this page, so stale numbers and "resumed" messages must not be shown.
let stopped = null;
const frameClock = { frames: -1, at: 0 };
function stopEmulation(reason) {
  if (stopped) return;
  stopped = reason || 'エラー';
  watchdog.reported = true;
  resetInput();
  setTouchDisabled(true);
}

// Watchdog: the stats above are read from shared memory, so they keep updating even when the
// emulator thread is stuck — a frame counter that stops while "running" means a freeze.
const watchdog = { frames: -1, since: 0, reported: false, frozenAt: -1 };
function checkFreeze(status, frames, now) {
  if (stopped) return;
  if (status !== 2 || frames !== watchdog.frames) {
    // Only a counter that moves past the frame where the freeze was reported is a real resume.
    if (watchdog.reported && status === 2 && watchdog.frozenAt >= 0 && frames > watchdog.frozenAt) {
      log(`[watchdog] l'emulazione è ripartita (frame ${watchdog.frozenAt} → ${frames})`);
      notice('エミュレーションが再開しました。', 'info');
    }
    watchdog.frames = frames;
    watchdog.since = now;
    watchdog.reported = false;
    watchdog.frozenAt = -1;
    return;
  }
  if (!watchdog.reported && now - watchdog.since > 5000 && !document.hidden) {
    watchdog.reported = true;
    watchdog.frozenAt = frames;
    log(`[watchdog] nessun frame da ${((now - watchdog.since) / 1000).toFixed(1)} s (fermo a ${frames})`);
    notice(`エミュレーションが止まっているようです（フレーム ${frames} で停止）。メニュー →「詳細情報」→「ログを書き出す」で記録できます。`, 'bad');
  }
}

// Per-second breakdown sent by the worker (see gaemboy3ds-worker.js): kept for the log export.
const perfHistory = [];
let romCopyPct = null;
function onPerf(p) {
  const t = bench.startedAt ? (performance.now() - bench.startedAt) / 1000 : 0;
  perfHistory.push({ t: Math.round(t * 10) / 10, ...p });
  romCopyPct = p.romCopy;
  if (perfHistory.length > 900) perfHistory.splice(0, perfHistory.length - 900);
  const glTotal = Object.values(p.gl).reduce((a, b) => a + b, 0);
  const links = p.compiles.linkProgram || 0;
  const el = $('s-perf');
  el.textContent = `GL ${glTotal.toFixed(0)} ms/秒 · シェーダー ${(p.gl.shader || 0).toFixed(0)} ms` +
    `${links ? `（リンク ${links}）` : ''} · ファイル ${p.fileMs} ms` +
    `${p.romCopy != null && p.romCopy < 100 ? ` · ゲームのコピー ${p.romCopy}%` : ''} · 最大 ${p.tickMax} ms`;
  el.className = p.tickMax > 100 ? 'bad' : p.tickMax > 34 ? 'mid' : '';
  for (const l of p.long) log(`[perf] chiamata lenta: ${l}`);
}

function downloadLog() {
  const report = {
    when: new Date().toISOString(),
    userAgent: navigator.userAgent,
    cores: navigator.hardwareConcurrency,
    url: location.href,
    renderer: ctx ? 'software' : 'webgl2',
    rom: $('rom-info').textContent,
    notice: $('notice').hidden ? '' : $('notice').textContent,
    watchdog,
    audio: { ...audio.snapshot(), coreFrames: memory ? readI('audioFrames') : null, coreSeconds: memory ? readI('audioFrames') / AUDIO_HZ : null,
      ringWrite: memory ? readI('audioWrite') >>> 0 : null, ringRead: memory ? readI('audioRead') >>> 0 : null,
      coreDropped: memory ? readI('audioDropped') : null },
    stats: bench.frames.slice(-240),
    perf: perfHistory,
    logs: logHistory,
  };
  const blob = new Blob([JSON.stringify(report, null, 1)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `gaemboy3ds-log-${Date.now()}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
$('dl-log').onclick = downloadLog;

// ---------------------------------------------------------------- local game library
// Chromium keeps a FileSystemDirectoryHandle (permission may be asked again after a reload);
// Safari/Firefox use <input webkitdirectory>, whose files must be selected again on each visit.
const LIB_META_KEY = 'gb3ds-library-meta';
const LIB_LAST_KEY = 'gb3ds-library-last';
const hasDirectoryPicker = typeof window.showDirectoryPicker === 'function';
let library = null; // { folderName, games, truncated, live }
let rootHandle = null;
let pendingGamePath = null; // game to launch once the folder is selected again (Safari/Firefox)

function libStatus(text, error = false) {
  $('lib-status').textContent = text;
  $('lib-status').className = error ? 'bad' : '';
}

function formatSize(bytes) {
  return bytes >= 1073741824 ? `${(bytes / 1073741824).toFixed(2)} GB` : `${(bytes / 1048576).toFixed(1)} MB`;
}

function renderLibrary() {
  const list = $('lib-list');
  list.replaceChildren();
  $('library').hidden = !library && !rootHandle;
  $('lib-forget').disabled = !library && !rootHandle;
  $('lib-refresh').disabled = !library && !rootHandle;
  if (!library) return;
  $('lib-filter').hidden = library.games.length < 8;
  const query = $('lib-filter').value.trim().toLowerCase();
  const last = localStorage.getItem(LIB_LAST_KEY);
  for (const game of library.games) {
    if (query && !game.path.toLowerCase().includes(query)) continue;
    const item = document.createElement('li');
    const play = document.createElement('button');
    play.type = 'button';
    play.textContent = '起動';
    play.disabled = !!worker;
    if (!library.live) play.title = hasDirectoryPicker
      ? '読み取りの許可をもう一度求めてから起動します'
      : 'フォルダーの選択画面を開きます。同じフォルダーを選ぶと起動します';
    play.onclick = () => (library.live ? launchGame(game) : reconnectAndLaunch(game));
    const label = document.createElement('span');
    label.className = 'game';
    label.textContent = game.path + (game.path === last ? '  · 前回起動' : '');
    const meta = document.createElement('span');
    meta.className = 'meta';
    meta.textContent = formatSize(game.size);
    item.append(play, label, meta);
    list.append(item);
  }
}

function showLibrary(result, live) {
  library = { ...result, live };
  const count = result.games.length;
  const where = result.folderName ? `「${result.folderName}」` : 'フォルダー';
  let text = count ? `${where}に${count}本あります。` : `${where}に3DSのゲームが見つかりません。`;
  if (result.truncated) text += '（最初の2000ファイルまで表示）';
  if (!live) {
    text += hasDirectoryPicker
      ? '「フォルダーに再接続」で読み直します。'
      : '「起動」を押して同じフォルダーを選んでください。';
  }
  libStatus(text);
  try {
    localStorage.setItem(LIB_META_KEY, JSON.stringify(metadataOf(result)));
  } catch { /* metadata only: the library still works for this session */ }
  renderLibrary();
}

async function scanRoot(requestAccess) {
  if (!rootHandle) return;
  let permission = await rootHandle.queryPermission({ mode: 'read' });
  if (permission !== 'granted' && requestAccess) permission = await rootHandle.requestPermission({ mode: 'read' });
  if (permission !== 'granted') {
    $('lib-refresh').textContent = 'フォルダーに再接続';
    const saved = readSavedMetadata();
    if (saved) showLibrary(saved, false);
    else libStatus(`フォルダー「${rootHandle.name}」を記憶しています。「フォルダーに再接続」で読み込みます。`);
    renderLibrary();
    return;
  }
  $('lib-refresh').textContent = '更新';
  libStatus('フォルダーを読んでいます…');
  showLibrary(await scanDirectoryHandle(rootHandle), true);
}

function readSavedMetadata() {
  try {
    const saved = JSON.parse(localStorage.getItem(LIB_META_KEY) || 'null');
    return saved && Array.isArray(saved.games) ? saved : null;
  } catch {
    return null;
  }
}

// Browsers cannot reopen a folder without a user gesture, nor preselect its path in the dialog;
// the click on «Gioca» provides the gesture, and macOS usually opens the last used folder.
async function reconnectAndLaunch(game) {
  if (worker) return;
  ensureAudio('ライブラリ再接続');
  if (!hasDirectoryPicker) {
    pendingGamePath = game.path;
    libStatus(`「${game.name}」を起動するには、フォルダー「${library.folderName || 'ゲーム'}」を選んでください。`);
    $('lib-dir').value = '';
    $('lib-dir').click();
    return;
  }
  if (!rootHandle) {
    await pickFolder();
  } else {
    try {
      await scanRoot(true);
    } catch (err) {
      libStatus(`フォルダーを読めません: ${err.message}`, true);
      return;
    }
  }
  if (library?.live) launchFromLibrary(game.path, game.size);
}

function launchFromLibrary(path, size) {
  const candidates = library.games.filter((g) => g.path === path);
  const game = candidates.find((g) => g.size === size) || candidates[0];
  if (game) launchGame(game);
  else libStatus(`「${path}」は選んだフォルダーにありません。更新した一覧からゲームを選んでください。`, true);
}

async function pickFolder() {
  pendingGamePath = null;
  if (!hasDirectoryPicker) {
    $('lib-dir').value = '';
    $('lib-dir').click();
    return;
  }
  try {
    const handle = await window.showDirectoryPicker({ id: 'gb3ds-games', mode: 'read' });
    rootHandle = handle;
    try {
      await saveRootHandle(handle);
    } catch (err) {
      libStatus(`再読み込み後はこのフォルダーを記憶できません: ${err.message}`, true);
    }
    await scanRoot(true);
  } catch (err) {
    if (err.name !== 'AbortError') libStatus(`フォルダーを読めません: ${err.message}`, true);
  }
}

async function launchGame(game) {
  if (worker) return;
  ensureAudio('ライブラリ起動');
  try {
    const file = await openGame(game);
    localStorage.setItem(LIB_LAST_KEY, game.path);
    boot(file);
  } catch (err) {
    const missing = err.name === 'NotFoundError' || err.name === 'NotReadableError';
    libStatus(missing
      ? `「${game.path}」を読めなくなりました（移動・名前の変更・更新のいずれか）。「${$('lib-refresh').textContent}」を押してください。`
      : `「${game.path}」を開けません: ${err.message}`, true);
  }
}

$('lib-pick').onclick = pickFolder;
$('lib-dir').onchange = (e) => {
  const pending = pendingGamePath;
  pendingGamePath = null;
  if (!e.target.files.length) return;
  const previous = library?.games.find((g) => g.path === pending);
  $('lib-refresh').textContent = '更新';
  showLibrary(gamesFromFileList(e.target.files), true);
  if (pending) launchFromLibrary(pending, previous?.size);
};
$('lib-dir').addEventListener('cancel', () => { pendingGamePath = null; });
$('lib-refresh').onclick = () => {
  if (rootHandle) scanRoot(true).catch((err) => libStatus(`フォルダーを読めません: ${err.message}`, true));
  else pickFolder();
};
$('lib-forget').onclick = async () => {
  try {
    await forgetRootHandle();
  } catch { /* nothing stored */ }
  localStorage.removeItem(LIB_META_KEY);
  localStorage.removeItem(LIB_LAST_KEY);
  rootHandle = null;
  library = null;
  $('lib-dir').value = '';
  $('lib-refresh').textContent = '更新';
  $('lib-filter').hidden = true;
  libStatus('フォルダーの登録を解除しました。ブラウザー内のセーブはそのままです。');
  renderLibrary();
};
$('lib-filter').oninput = renderLibrary;

(async function restoreLibrary() {
  if (!hasDirectoryPicker) {
    $('lib-refresh').textContent = 'フォルダーを選び直す';
    const saved = readSavedMetadata();
    if (saved) showLibrary(saved, false);
    return;
  }
  try {
    rootHandle = (await loadRootHandle()) || null;
    await scanRoot(false);
  } catch (err) {
    libStatus(`フォルダーを復元できません: ${err.message}`, true);
  }
})();

// ---------------------------------------------------------------- UI
async function startDemo(name) {
  ensureAudio(`デモ ${name}`);
  try {
    const res = await fetch(`./homebrew/${name}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    boot(new File([await res.blob()], name));
  } catch (err) {
    notice(`デモ ${name} を開けません: ${err.message}。「ファイルから開く」を使ってください。`, 'bad');
  }
}
$('demo').onclick = () => startDemo($('demo').dataset.file);
$('demo3d').onclick = () => startDemo($('demo3d').dataset.file);
// Hosted builds only ship redistributable demos: hide buttons whose file is not deployed.
function hideEmptyDemos() {
  const picker = document.querySelector('.demo-picker');
  if (picker && ['demo', 'demo3d'].every((id) => $(id).hidden)) picker.hidden = true;
}
for (const id of ['demo', 'demo3d']) {
  const hide = () => { $(id).hidden = true; hideEmptyDemos(); };
  fetch(`./homebrew/${$(id).dataset.file}`, { method: 'HEAD' })
    .then((r) => { if (!r.ok) hide(); })
    .catch(hide);
}
$('pick').onclick = () => $('file').click();
$('file').onchange = (e) => {
  const file = e.target.files[0];
  if (!file) return;
  ensureAudio('ROMを開く');
  boot(file);
};
addEventListener('dragover', (e) => e.preventDefault());
addEventListener('drop', (e) => {
  e.preventDefault();
  const file = e.dataTransfer?.files?.[0];
  if (!file || worker) return;
  ensureAudio('ドロップ');
  boot(file);
});
$('throttle').onclick = () => {
  const next = readI('throttle') ? 0 : 1;
  writeI('throttle', next);
  $('throttle').textContent = next ? '速度: 60fps（標準）' : '速度: 最大';
};
$('audio').onclick = () => {
  audioOn = !audioOn;
  audio.setEnabled(audioOn);
  if (audioOn) ensureAudio('音声ボタン');
  $('audio').textContent = audioOn ? '音声: オン' : '音声: オフ';
};
$('save').onclick = () => worker && worker.postMessage({ type: 'sync' });
// Menu sheet: a main list and one sub panel at a time (通常セーブ, ステートセーブ, 画面と操作, 音声, 詳細情報).
const PANEL_TITLES = { saves: '通常セーブ', states: 'ステートセーブ', controls: '画面と操作', sound: '音声', details: '詳細情報' };
function showPanel(name) {
  const main = gameMenu.querySelector('[data-panel="main"]');
  const sub = gameMenu.querySelector('[data-panel="sub"]');
  main.hidden = !!name;
  sub.hidden = !name;
  for (const section of sub.querySelectorAll('[data-section]')) section.hidden = section.dataset.section !== name;
  if (name) {
    sub.querySelector('.panel-title').textContent = PANEL_TITLES[name];
    if (name === 'details') renderAudioStats();
  }
  gameMenu.scrollTop = 0;
}
for (const row of gameMenu.querySelectorAll('[data-open-panel]')) row.onclick = () => showPanel(row.dataset.openPanel);
gameMenu.querySelector('[data-close-panel]').onclick = () => showPanel(null);
$('open-menu').onclick = () => {
  resetInput();
  showPanel(null);
  gameMenu.showModal();
  refreshFeatureControls();
};
$('close-menu').onclick = () => gameMenu.close();
// Tapping the dimmed game around the sheet also returns to the game.
gameMenu.addEventListener('click', (e) => { if (e.target === gameMenu) gameMenu.close(); });
gameMenu.addEventListener('close', () => {
  resetInput();
  refreshFeatureControls();
  canvas.focus({ preventScroll: true });
});
$('leave-game').onclick = () => $('back-library').click();
$('adjust-layout').onclick = () => {
  gameMenu.close();
  layoutEditor.enter();
};
$('back-library').onclick = async () => {
  if (!confirm('ライブラリに戻りますか？ ゲーム内でセーブしていない進行と、保存していないステートは失われます。')) return;
  resetInput();
  if (storageAvailable) {
    const result = await performFeature('sync-saves');
    if (!result) return;
  }
  // A fresh document is required to recreate the worker and its transferred canvas.
  const url = new URL(location.href);
  url.searchParams.delete('demo');
  location.replace(url.href);
};

$('state-slot').onchange = refreshFeatureControls;
$('state-save').onclick = () => {
  const slot = slots.find((item) => item.slot === Number($('state-slot').value));
  if (slot?.exists && !confirm(`スロット${slot.slot}のステートを上書きしますか？`)) return;
  performFeature('save-state', { slot: Number($('state-slot').value) }, 'ステートをブラウザー内に保存しました。');
};
$('state-load').onclick = () => {
  performFeature('load-state', { slot: Number($('state-slot').value) }, 'ステートを読み込みました。');
};
$('state-delete').onclick = () => {
  const slot = Number($('state-slot').value);
  if (confirm(`スロット${slot}のステートを削除しますか？`)) {
    performFeature('delete-state', { slot }, 'ステートを削除しました。');
  }
};
$('export-saves').onclick = async () => {
  const result = await performFeature('export-saves');
  if (!result) return;
  const url = URL.createObjectURL(result.archive);
  const link = document.createElement('a');
  link.href = url;
  link.download = `gaemboy3ds-backup-${new Date().toISOString().slice(0, 10)}.zip`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  featureMessage(`通常セーブZIPを書き出しました（${result.files}ファイル）。`);
};
$('cheat-add').onclick = async () => {
  const name = $('cheat-name').value.trim();
  const code = $('cheat-code').value.trim();
  if (!name || !code) {
    featureMessage('名前とGatewayコードを入力してください。', true);
    return;
  }
  const result = await performFeature('add-cheat', {
    name, code, enabled: $('cheat-enabled').checked,
  }, 'チートを追加しました。');
  if (result) {
    $('cheat-name').value = '';
    $('cheat-code').value = '';
    $('cheat-enabled').checked = false;
  }
};

// ---------------------------------------------------------------- microphone and camera
let microphoneStream = null;
let microphoneContext = null;
let microphoneNode = null;
let microphoneBuffer = null;
let cameraStream = null;
let cameraVideo = null;
let cameraTimer = null;
let pageActive = true;

function stopMicrophone() {
  if (microphoneBuffer) Atomics.store(new Int32Array(microphoneBuffer, 0, 3), 2, 0);
  if (worker) worker.postMessage({ type: 'microphone-buffer', buffer: null });
  if (microphoneStream) microphoneStream.getTracks().forEach((track) => track.stop());
  if (microphoneNode) microphoneNode.disconnect();
  if (microphoneContext && microphoneContext.state !== 'closed') {
    microphoneContext.close().catch((err) => log(`[microfono] chiusura: ${err}`));
  }
  microphoneStream = microphoneContext = microphoneNode = microphoneBuffer = null;
  $('mic-toggle').textContent = 'マイクを有効にする';
  $('mic-status').textContent = 'オフ';
}

async function startMicrophone() {
  if (!navigator.mediaDevices?.getUserMedia || !window.AudioWorkletNode || !window.SharedArrayBuffer) {
    throw new Error('このブラウザーはマイクの取り込みに対応していません。');
  }
  const stream = await navigator.mediaDevices.getUserMedia({ audio: {
    channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false,
  }, video: false });
  if (!pageActive) {
    stream.getTracks().forEach((track) => track.stop());
    throw new Error('ページが閉じられました。');
  }
  microphoneStream = stream;
  try {
    microphoneContext = new AudioContext({ latencyHint: 'interactive' });
    await microphoneContext.audioWorklet.addModule('./gaemboy3ds-microphone.js?v=26');
    if (!pageActive) throw new Error('ページが閉じられました。');
    microphoneBuffer = new SharedArrayBuffer(12 + 65536 * 2);
    microphoneNode = new AudioWorkletNode(microphoneContext, 'gaemboy3ds-microphone', {
      numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1],
      processorOptions: { buffer: microphoneBuffer },
    });
    const source = microphoneContext.createMediaStreamSource(stream);
    const silent = microphoneContext.createGain();
    silent.gain.value = 0;
    source.connect(microphoneNode).connect(silent).connect(microphoneContext.destination);
    worker.postMessage({ type: 'microphone-buffer', buffer: microphoneBuffer });
    await microphoneContext.resume();
    if (!pageActive || microphoneContext.state !== 'running') throw new Error('マイクの取り込みを開始できませんでした。');
    stream.getAudioTracks()[0].addEventListener('ended', () => {
      stopMicrophone();
      featureMessage('マイクが切断されました。', true);
      refreshFeatureControls();
    }, { once: true });
    microphoneNode.addEventListener('processorerror', () => {
      stopMicrophone();
      featureMessage('マイクの処理が止まりました。', true);
      refreshFeatureControls();
    }, { once: true });
    $('mic-toggle').textContent = 'マイクを無効にする';
    $('mic-status').textContent = 'オン';
  } catch (err) {
    stopMicrophone();
    throw err;
  }
}

function stopCamera() {
  if (cameraTimer) clearInterval(cameraTimer);
  if (memory && cameraBuffer) Atomics.store(new Int32Array(memory.buffer, cameraBuffer, 2), 1, 0);
  if (cameraStream) cameraStream.getTracks().forEach((track) => track.stop());
  if (cameraVideo) cameraVideo.srcObject = null;
  cameraStream = cameraVideo = cameraTimer = null;
  $('camera-toggle').textContent = 'カメラを有効にする';
  $('camera-status').textContent = 'オフ';
}

async function startCamera() {
  if (!navigator.mediaDevices?.getUserMedia || !cameraBuffer) {
    throw new Error('このブラウザーはカメラの取り込みに対応していません。');
  }
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: { ideal: $('camera-facing').value }, width: { ideal: 320 }, height: { ideal: 240 } },
    audio: false,
  });
  if (!pageActive) {
    stream.getTracks().forEach((track) => track.stop());
    throw new Error('ページが閉じられました。');
  }
  cameraStream = stream;
  try {
    cameraVideo = document.createElement('video');
    cameraVideo.muted = true;
    cameraVideo.playsInline = true;
    cameraVideo.srcObject = stream;
    await cameraVideo.play();
    if (!pageActive) throw new Error('ページが閉じられました。');
    const frameCanvas = document.createElement('canvas');
    frameCanvas.width = 320;
    frameCanvas.height = 240;
    const context = frameCanvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('カメラの映像を準備できません。');
    cameraTimer = setInterval(() => {
      try {
        if (!cameraVideo?.videoWidth) return;
        context.drawImage(cameraVideo, 0, 0, 320, 240);
        const pixels = context.getImageData(0, 0, 320, 240).data;
        const header = new Int32Array(memory.buffer, cameraBuffer, 2);
        if (Atomics.compareExchange(header, 0, 0, 1) !== 0) return;
        try {
          new Uint8Array(memory.buffer, cameraBuffer + 8, pixels.length).set(pixels);
          Atomics.store(header, 1, 1);
        } finally {
          Atomics.store(header, 0, 0);
        }
      } catch (err) {
        stopCamera();
        featureMessage(`カメラが止まりました: ${err.message || err}`, true);
        refreshFeatureControls();
      }
    }, 1000 / 30);
    stream.getVideoTracks()[0].addEventListener('ended', () => {
      stopCamera();
      featureMessage('カメラが切断されました。', true);
      refreshFeatureControls();
    }, { once: true });
    $('camera-toggle').textContent = 'カメラを無効にする';
    $('camera-status').textContent = 'オン';
  } catch (err) {
    stopCamera();
    throw err;
  }
}

async function toggleMedia(kind) {
  mediaBusy = true;
  refreshFeatureControls();
  try {
    if (kind === 'microfono') {
      if (microphoneStream) stopMicrophone();
      else await startMicrophone();
    } else {
      if (cameraStream) stopCamera();
      else await startCamera();
    }
  } catch (err) {
    featureMessage(`${kind === 'microfono' ? 'マイク' : 'カメラ'}を有効にできません: ${err.message || err}`, true);
  } finally {
    mediaBusy = false;
    refreshFeatureControls();
  }
}
$('mic-toggle').onclick = () => toggleMedia('microfono');
$('camera-toggle').onclick = () => toggleMedia('fotocamera');
addEventListener('pagehide', () => {
  resetInput();
  pageActive = false;
  stopMicrophone();
  stopCamera();
  if (worker) worker.postMessage({ type: 'sync' });
});

const isControl = (target) => target instanceof Element &&
  !!target.closest('input, textarea, select, button, summary, a, [contenteditable="true"]');
addEventListener('keydown', (e) => {
  if (!memory || gameMenu.open || layoutEditor.active || readI('status') !== 2 || isControl(e.target)) return;
  if (e.code in KEYMAP) { keyButtons |= 1 << KEYMAP[e.code]; e.preventDefault(); }
  if (e.code in STICK_KEYS) { keySticks.add(e.code); e.preventDefault(); }
});
addEventListener('keyup', (e) => {
  if (e.code in KEYMAP) { keyButtons &= ~(1 << KEYMAP[e.code]); if (!isControl(e.target)) e.preventDefault(); }
  if (e.code in STICK_KEYS) { keySticks.delete(e.code); if (!isControl(e.target)) e.preventDefault(); }
});
let screenPointer = null;
function resetInput() {
  keyButtons = 0;
  keySticks.clear();
  touchControls.reset();
  screenPointer = null;
  if (memory) {
    for (const key of ['buttons', 'analogLX', 'analogLY', 'analogRX', 'analogRY', 'pointerDown']) writeI(key, 0);
  }
}
addEventListener('blur', resetInput);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) resetInput();
});

// libretro pointer space is [-0x7fff, 0x7fff] over the whole output frame; the core maps it onto
// the bottom screen when it falls inside its rectangle. Works for mouse, pen and touch.
function pointer(e, down) {
  if (!memory || gameMenu.open || layoutEditor.active || readI('status') !== 2) return;
  const r = canvas.getBoundingClientRect();
  const coordinate = (position, start, size) =>
    Math.round(Math.max(-1, Math.min(1, ((position - start) / size) * 2 - 1)) * 0x7fff);
  writeI('pointerX', coordinate(e.clientX, r.left, r.width));
  writeI('pointerY', coordinate(e.clientY, r.top, r.height));
  if (down !== undefined) writeI('pointerDown', down ? 1 : 0);
}
canvas.addEventListener('pointerdown', (e) => {
  if (screenPointer !== null || !memory || gameMenu.open || layoutEditor.active || readI('status') !== 2) return;
  e.preventDefault();
  screenPointer = e.pointerId;
  canvas.setPointerCapture(e.pointerId);
  pointer(e, true);
});
canvas.addEventListener('pointermove', (e) => { if (screenPointer === e.pointerId) pointer(e); });
function releaseScreen(e) {
  if (screenPointer !== e.pointerId) return;
  if (memory) writeI('pointerDown', 0);
  screenPointer = null;
}
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) canvas.addEventListener(type, releaseScreen);

// iOS Safari: stop pinch/double-tap zoom, rubber-band scroll and long-press callouts while playing.
const playing = () => document.body.classList.contains('playing');
const insideMenu = (target) => target instanceof Element && !!target.closest('#game-menu, #layout-editor');
for (const type of ['gesturestart', 'gesturechange', 'gestureend']) {
  document.addEventListener(type, (e) => e.preventDefault());
}
document.addEventListener('touchmove', (e) => {
  if (playing() && !insideMenu(e.target)) e.preventDefault();
}, { passive: false });
let lastTouchEnd = 0;
document.addEventListener('touchend', (e) => {
  const now = Date.now();
  if (playing() && !insideMenu(e.target) && now - lastTouchEnd < 350) e.preventDefault();
  lastTouchEnd = now;
}, { passive: false });
document.addEventListener('dblclick', (e) => {
  if (playing() && !insideMenu(e.target)) e.preventDefault();
});
document.addEventListener('contextmenu', (e) => {
  if (playing() && !insideMenu(e.target)) e.preventDefault();
});
// iOS only lets audio start from a user gesture. A touch pointerdown is not an activation
// event, so with the fix the context is created/resumed on pointerup, touchend, click and keydown
// (capture phase, so it runs before handlers that preventDefault). ?audiofix=0 keeps the old
// pointerdown-only resume. An interrupted context (call, Siri, background) resumes on the next
// gesture, or when the page becomes visible again if iOS allows it.
for (const type of audio.gestureEvents) {
  document.addEventListener(type, (e) => audio.gesture(e.pointerType ? `${type}(${e.pointerType})` : type), { capture: true });
}
// Leaving the page (another app, tab or the home screen) suspends the sound so it does not keep
// playing in the background (the 'playback' session would allow it); coming back resumes it, or
// the next tap does if iOS wants a gesture. The emulation itself is not paused here.
document.addEventListener('visibilitychange', () => {
  if (document.hidden) audio.hide('画面を離れた（visibilitychange）');
  else audio.show('画面に復帰（visibilitychange）');
});
addEventListener('pagehide', () => audio.hide('pagehide'));
addEventListener('pageshow', () => { if (!document.hidden) audio.show('pageshow'); });

const params = new URLSearchParams(location.search);
if (params.has('mute')) { audioOn = false; audio.setEnabled(false); $('audio').textContent = '音声: オフ'; }
if (params.get('demo') !== null) (params.get('demo') === '3d' ? $('demo3d') : $('demo')).click();

$('import-backup').onclick = () => $('backup-file').click();

// Home "…" sheet: secondary actions (open a file or folder, restore saves, library maintenance, updates).
const homeMenu = $('home-menu');
$('home-more').onclick = () => homeMenu.showModal();
$('close-home-menu').onclick = () => homeMenu.close();
homeMenu.addEventListener('click', (e) => {
  if (e.target === homeMenu || e.target.closest?.('[data-close-sheet]')) homeMenu.close();
});

// Safari's visible height changes with its toolbars and the keyboard: --vvh follows it.
function trackViewport() {
  const h = window.visualViewport?.height || window.innerHeight;
  document.documentElement.style.setProperty('--vvh', `${Math.round(h)}px`);
  layoutEditor.apply();
  requestAnimationFrame(() => layoutEditor.apply());
}
trackViewport();
window.visualViewport?.addEventListener('resize', trackViewport);
addEventListener('resize', trackViewport);
addEventListener('orientationchange', () => setTimeout(trackViewport, 300));
$('backup-file').onchange = async event => {
  try {
    const file = event.target.files[0]; if (!file) return;
    if (file.size > 32 * 1024 * 1024) throw new Error('ZIPは32MBまでです。');
    const bytes = await file.arrayBuffer(); const entries = parseBackup(bytes);
    if (!confirm(`${entries.length}個のセーブファイルを次回のゲーム起動前に復元します。同名のファイルを上書きします。続けますか？`)) return;
    stagedBackup = bytes; notice('復元を予約しました。ゲームを選択してください。');
  } catch (err) { notice(err.message, 'bad'); }
  event.target.value = '';
};

// ---------------------------------------------------------------- updates and private library
// A game counts as running from boot until the page is left (the worker cannot be restarted).
const gameRunning = () => !!worker && !stopped;
async function persistSaves() {
  if (!worker) return;
  if (!memory) throw new Error('エミュレーターの準備が終わっていません。');
  if (!storageAvailable) throw new Error('ブラウザー内のセーブ領域を使用できません。');
  const result = await performFeature('sync-saves');
  if (!result) throw new Error($('feature-status').textContent || '保存に失敗しました。');
}
window.__gb3dsUpdates = initUpdates({ isPlaying: gameRunning, persistSaves, log });
initCloudLibrary({ boot, notice, log, version: '26' });
