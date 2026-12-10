// Play screen for an RPG Maker MZ game of the private library (rpgmz.html?id=<id>).
// The game runs in a same-origin iframe whose files come from this device only (offline-sw.js
// serves rpgmz/<id>/... from Cache Storage). Touch controls are the game's own.
// PC mode (rpgmz.html?pc=<id>): a game of a PC of the home network (scripts/lan-play-server.py),
// played inside this app: offline-sw.js relays rpgmz-lan/<id>/... to that PC; saves are kept there.
// LAN mode (rpgmz.html?lan=<id>, this page served by that PC itself): the game comes from that PC
// (games/<id>/...) and its saves are kept there; no Service Worker.
import { ID_RE, importSaves, readyInfo } from './gaemboy3ds-rpgmz.js?v=26';
import { fetchLanGames, LAN_ID_RE, loadLanAddress, loadLanToken, OFFLINE_TEXT, syncWorkerConfig } from './gaemboy3ds-lan.js?v=26';
import { DPAD, HOME, MENU, initPcPad, KEYBOARD_KEYS, keyLabel } from './gaemboy3ds-rpgmz-pad.js?v=26';

const $ = (id) => document.getElementById(id);
const frame = $('game');
const message = $('message');
const menu = $('menu');
const params = new URLSearchParams(location.search);
const id = params.get('id') || '';
const lan = params.get('lan') || '';
const pc = params.get('pc') || '';
const home = lan ? '/' : './';
// The virtual buttons' layout is kept per game: the library id, or the id of the PC's game.
const gameKey = id ? `lib:${id}` : pc ? `lan:${pc}` : lan ? `lan:${lan}` : '';
const base = new URL('./', location.href).href;

function show(text, html = false) {
  message.hidden = false;
  if (html) message.innerHTML = `<div>${text}</div>`; else message.textContent = text;
}

async function controlled() {
  if (!('serviceWorker' in navigator)) return false;
  if (navigator.serviceWorker.controller) return true;
  // First visit without the offline worker: register it, then reload once so it controls the page.
  await navigator.serviceWorker.register('./offline-sw.js');
  await navigator.serviceWorker.ready;
  if (!sessionStorage.getItem('rpgmz-reload')) {
    sessionStorage.setItem('rpgmz-reload', '1');
    location.reload();
    return new Promise(() => {});
  }
  return !!navigator.serviceWorker.controller;
}

function hint() {
  const el = $('hint');
  const portrait = () => innerHeight > innerWidth * 1.1;
  if (!portrait()) return;
  el.hidden = false;
  const hide = () => { el.hidden = true; };
  setTimeout(hide, 5000);
  addEventListener('resize', () => { if (!portrait()) hide(); });
}

async function gameWindow(timeoutMs = 20000) {
  const t0 = Date.now();
  for (;;) {
    const win = frame.contentWindow;
    if (win?.$dataSystem && win.StorageManager && win.localforage && win.pako) return win;
    if (Date.now() - t0 > timeoutMs) throw new Error('ゲームの読み込みが終わっていません。タイトル画面が出てからもう一度お試しください。');
    await new Promise((r) => setTimeout(r, 200));
  }
}

// MZ / MV fill the window only on phones and NW.js; this screen always fits the game to the window
// (same as pressing F3 in the game). Graphics is ready a moment after the iframe's load event
// (MZ: Graphics._app, MV: Graphics._renderer).
async function stretch() {
  for (let i = 0; i < 100; i++) {
    const g = frame.contentWindow?.Graphics;
    if ((g?._app || g?._renderer) && g._updateAllElements) {
      if (!g._stretchEnabled) { g._stretchEnabled = true; g._updateAllElements(); }
      return;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
}

async function mainLan() {
  if (!LAN_ID_RE.test(lan)) { show('ゲームが指定されていません。<a href="/">一覧へ戻る</a>', true); return; }
  $('import-box').hidden = true;
  $('save-note').textContent = 'セーブはPC側（このゲーム専用のフォルダー）に保存されます。PCのサーバーを止めるとセーブ・ロードできません。';
  $('menu-home').querySelector('span').textContent = 'ゲーム一覧へ戻る';
  const res = await fetch('/api/games', { cache: 'no-store' });
  if (res.status === 401) { location.href = '/'; return; }
  const game = res.ok ? (await res.json()).find((g) => g.id === lan) : null;
  if (!game) { show('このゲームはPC側の設定にありません。<a href="/">一覧へ戻る</a>', true); return; }
  document.title = game.title;
  $('menu-title').textContent = game.title;
  frame.src = `/games/${encodeURIComponent(lan)}/index.html`;
  frame.hidden = false;
  frame.addEventListener('load', () => { message.hidden = true; frame.focus(); stretch(); });
  $('menu-btn').hidden = false;
  $('home-btn').hidden = false;
  startPad();
  hint();
}

async function mainPc() {
  if (!LAN_ID_RE.test(pc)) { show('ゲームが指定されていません。<a href="./">ホームへ戻る</a>', true); return; }
  $('import-box').hidden = true;
  $('save-note').textContent = 'セーブはPC側（このゲーム専用のフォルダー）に保存されます。PCのサーバーにつながらないときはセーブ・ロードできません。';
  if (!(await controlled())) {
    show('このブラウザーではオフライン用の仕組み（Service Worker）が使えないため起動できません。<a href="./">ホームへ戻る</a>', true);
    return;
  }
  const address = loadLanAddress();
  const token = address && loadLanToken(address);
  if (!token) {
    show('PCのサーバーに接続していません。ホームのPCタブの「設定」から接続してください。<br><a href="./">ホームへ戻る</a>', true);
    return;
  }
  show('PCに接続しています…');
  const result = await fetchLanGames(address, token.token);
  if (result.status !== 'ok') {
    show(`${result.status === 'login' ? '合言葉の有効期限が切れました。ホームのPCタブの「設定」から接続し直してください。' : OFFLINE_TEXT}`
      + '<br><button id="retry" type="button">もう一度</button> <a href="./">ホームへ戻る</a>', true);
    $('retry').onclick = () => location.reload();
    return;
  }
  const game = result.games.find((g) => g.id === pc);
  if (!game) { show('このゲームはPCの設定にありません。<a href="./">ホームへ戻る</a>', true); return; }
  await syncWorkerConfig(token);
  document.title = game.title;
  $('menu-title').textContent = game.title;
  frame.src = `rpgmz-lan/${encodeURIComponent(pc)}/index.html`;
  frame.hidden = false;
  frame.addEventListener('load', () => { message.hidden = true; frame.focus(); stretch(); });
  $('menu-btn').hidden = false;
  $('home-btn').hidden = false;
  startPad();
  hint();
}

async function main() {
  if (pc) return mainPc();
  if (lan) return mainLan();
  if (!ID_RE.test(id)) { show('ゲームが指定されていません。<a href="./">ホームへ戻る</a>', true); return; }
  if (!(await controlled())) {
    show('このブラウザーではオフライン用の仕組み（Service Worker）が使えないため起動できません。<a href="./">ホームへ戻る</a>', true);
    return;
  }
  const ready = await readyInfo(id, { base });
  if (!ready) {
    show('このゲームは端末内に準備されていません。ホームのゲーム一覧から「起動」し直してください。<br><a href="./">ホームへ戻る</a>', true);
    return;
  }
  document.title = ready.title || 'RPGツクールMZ';
  $('menu-title').textContent = ready.title || 'メニュー';
  frame.src = `rpgmz/${id}/index.html`;
  frame.hidden = false;
  frame.addEventListener('load', () => { message.hidden = true; frame.focus(); stretch(); });
  $('menu-btn').hidden = false;
  $('home-btn').hidden = false;
  startPad();
  hint();
}

// Virtual buttons: the D-pad and free buttons holding the game's own Input keys or sending keyboard
// keys (see gaemboy3ds-rpgmz-pad.js). Adjust mode: move, resize, add, remove, label, choose the key.
let pad = null;
let capturing = null;
const keyValue = (key) => (key.input ? `in:${key.input}` : `kb:${key.keyCode}:${key.code}`);
function fillKeys(button) {
  const select = $('pad-key');
  select.textContent = '';
  const group = (label) => { const g = document.createElement('optgroup'); g.label = label; select.append(g); return g; };
  const option = (parent, value, text) => { const o = document.createElement('option'); o.value = value; o.textContent = text; parent.append(o); };
  const game = group('ゲームの操作');
  for (const k of pad.inputChoices()) option(game, `in:${k.name}`, k.label);
  const keyboard = group('キーボードのキー');
  const listed = KEYBOARD_KEYS.map((k) => ({ ...k }));
  if (!button.key.input && !listed.some((k) => keyValue(k) === keyValue(button.key))) listed.unshift({ ...button.key, label: keyLabel(button.key) });
  for (const k of listed) option(keyboard, keyValue(k), `${k.label} キー`);
  if (button.key.input && !pad.inputChoices().some((k) => k.name === button.key.input)) option(game, keyValue(button.key), button.key.input);
  option(select, 'capture', 'キーボードで押して指定…');
  select.value = keyValue(button.key);
}
function keyOf(value) {
  if (value.startsWith('in:')) return { input: value.slice(3) };
  const current = (pad.layout().buttons || []).find((b) => b.id === pad.selected)?.key;
  return KEYBOARD_KEYS.find((k) => keyValue(k) === value) || (current && keyValue(current) === value ? current : null);
}
function stopCapture() {
  if (!capturing) return;
  removeEventListener('keydown', capturing, true);
  capturing = null;
  $('pad-key-capture').hidden = true;
}
function startPad() {
  pad = initPcPad({
    root: $('pad'),
    menu: $('menu-btn'),
    home: $('home-btn'),
    gameKey,
    getWindow: () => frame.contentWindow,
    onChange: ({ editing, selected, button, scale, dpadVisible }) => {
      $('pad-editor').hidden = !editing;
      if (!editing) { stopCapture(); return; }
      const isDpad = [DPAD.id, MENU.id, HOME.id].includes(selected);
      $('pad-editor-name').textContent = isDpad ? button.name : button ? `「${button.label}」` : '';
      $('pad-scale').value = String(Math.round(scale * 100));
      $('pad-scale-value').textContent = `${Math.round(scale * 100)}%`;
      $('pad-dpad').checked = dpadVisible;
      $('pad-button-fields').hidden = !button || isDpad;
      if (button && !isDpad) {
        if (document.activeElement !== $('pad-label')) $('pad-label').value = button.label;
        if (!capturing) fillKeys(button);
      }
    },
  });
  $('pad-visible').checked = pad.visible;
}
$('pad-visible').onchange = (event) => pad?.setVisible(event.target.checked);
$('pad-adjust').onclick = () => { menu.close(); pad?.enter(); };
$('pad-done').onclick = () => { stopCapture(); pad?.exit(); $('pad-visible').checked = pad.visible; frame.focus(); };
$('pad-reset').onclick = () => {
  if (confirm('ボタンの数・ラベル・キーと配置（縦・横とも）を初期の状態に戻します。')) { stopCapture(); pad?.reset(); }
};
$('pad-scale').oninput = (event) => {
  $('pad-scale-value').textContent = `${event.target.value}%`;
  pad?.setScale(Number(event.target.value) / 100);
};
$('pad-editor-move').onclick = () => $('pad-editor').classList.toggle('bottom');
$('pad-add').onclick = () => { stopCapture(); if (!pad?.add()) alert('これ以上ボタンを増やせません。'); };
$('pad-remove').onclick = () => { stopCapture(); pad?.remove(); };
$('pad-dpad').onchange = (event) => pad?.setDpadVisible(event.target.checked);
$('pad-label').oninput = (event) => pad?.update(pad.selected, { label: event.target.value });
$('pad-label').onchange = () => pad?.select(pad.selected); // shows the stored label (empty → the key's name)
$('pad-key').onchange = (event) => {
  const value = event.target.value;
  if (value !== 'capture') { stopCapture(); const key = keyOf(value); if (key) pad?.update(pad.selected, { key }); return; }
  stopCapture();
  $('pad-key-capture').hidden = false;
  const id = pad.selected;
  capturing = (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (['Shift', 'Control', 'Alt', 'Meta'].includes(e.key) && e.repeat) return;
    stopCapture();
    if (e.key === 'Escape') { pad?.select(id); return; }
    pad?.update(id, { key: { code: e.code, key: e.key, keyCode: e.keyCode } });
  };
  addEventListener('keydown', capturing, true);
};

$('menu-btn').onclick = () => { pad?.releaseAll(); $('import-result').textContent = ''; menu.showModal(); };
$('menu-close').onclick = () => { menu.close(); frame.focus(); };
// Like the 3DS play screen's back button: a confirmation, then home.
function goHome() {
  if (confirm(`${lan ? 'ゲーム一覧' : 'ホーム'}に戻りますか？ ゲーム内でセーブしていない進行は失われます。`)) location.href = home;
}
$('menu-home').onclick = goHome;
$('home-btn').onclick = () => { pad?.releaseAll(); goHome(); };
$('pad-default').onclick = () => {
  if (confirm('この作品のボタンの数・ラベル・キーと配置を、まだ調整していないPC作品の初期値にします（調整済みの作品は変わりません）。')) {
    alert(pad?.makeDefault() ? '初期値にしました。' : '保存できませんでした。');
  }
};
$('menu-reload').onclick = () => {
  if (!confirm('ゲームを最初（タイトル画面）から読み込み直します。セーブしていない進行は失われます。')) return;
  menu.close();
  frame.contentWindow.location.reload();
};
$('import-file').onchange = async (event) => {
  const input = event.target;
  const out = $('import-result');
  const files = [...input.files];
  input.value = '';
  if (!files.length) return;
  out.textContent = '取り込んでいます…';
  try {
    const win = await gameWindow();
    const report = await importSaves(win, await Promise.all(files.map(async (f) => ({ name: f.name, text: await f.text() }))));
    const lines = [];
    if (report.imported.length) lines.push(`取り込みました: ${report.imported.join('、')}`);
    if (report.skipped.length) lines.push(`ブラウザー内に既にあるため飛ばしました: ${report.skipped.join('、')}`);
    if (report.invalid.length) lines.push(`読めない／対象外のファイル: ${report.invalid.join('、')}`);
    if (!lines.length) lines.push('取り込むものがありませんでした。');
    out.textContent = lines.join('\n');
    if (report.imported.length) {
      out.textContent += '\nゲームを読み込み直します…';
      setTimeout(() => { menu.close(); frame.contentWindow.location.reload(); }, 1200);
    }
  } catch (err) {
    out.textContent = `取り込めませんでした: ${err.message || err}`;
  }
};

main().catch((err) => show(`起動できません: ${err.message || err}`));
