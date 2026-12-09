// Virtual buttons for PC games (RPG Maker MZ, rpgmz.html): translucent buttons over the play screen.
// Touching the game itself still works as before (the buttons sit in a layer that lets other touches
// through). The D-pad is one fixed part (it can be hidden); the other buttons are free: add, remove,
// label them and choose what each one presses:
//   { input: 'ok' }                         an MZ Input name (Input.keyMapper / gamepadMapper), held
//                                           in Input._currentState while pressed
//   { code: 'KeyA', key: 'a', keyCode: 65 } a keyboard key: keydown / keyup sent to the game's
//                                           document (for plugins with their own keys); when MZ maps
//                                           its keyCode, that Input name is held too
//
// Layout: one for every PC game, stored under its own localStorage key; the 3DS layout
// (gaemboy3ds-layout.js, gb3ds-touch-layout-v1) is never read or written here.
//   { "version": 2, "visible": bool?, "dpadVisible": false?,
//     "buttons": [ { "id", "label", "key" } ]?,            only when not the default set
//     "landscape": { "<id>": { "x", "y", "s" } }, "portrait": { ... } }
//   x, y: offset from the button's base position as a fraction of the screen width / height; s: size.
//   Base: the default corner place for the default ids and the D-pad, the screen centre otherwise.
//   Landscape and portrait are kept apart (side bars vs. top and bottom bars). Version 1 (fixed
//   buttons) reads as the default buttons with its places kept; anything unreadable reads as the
//   defaults.
export const PC_LAYOUT_KEY = 'gb3ds-touch-layout-pc-v1';
// One layout per PC game ({ "lib:<library id>" | "lan:<PC game id>": layout }). A game without its
// own layout uses the one in PC_LAYOUT_KEY (the layout shared by every PC game until this version,
// kept as the start layout of the games not adjusted yet). A separate key, so a page of an older
// version still open somewhere, which rewrites PC_LAYOUT_KEY, never drops the per-game layouts.
export const PC_GAMES_KEY = 'gb3ds-touch-layout-pc-games-v1';
export const GAME_KEY_RE = /^(lib|lan):[A-Za-z0-9_.-]{1,40}$/;
export const MAX_GAME_LAYOUTS = 500;
export const LAYOUT_VERSION = 2;
export const SCALE_MIN = 0.6;
export const SCALE_MAX = 1.6;
export const MAX_BUTTONS = 24;
export const LABEL_MAX = 10;
export const ORIENTATIONS = ['landscape', 'portrait'];

export const DPAD = { id: 'dpad', name: '十字キー', keys: ['up', 'down', 'left', 'right'] };
// The D-pad is the 3DS play screen's D-pad (index.html .button-cross.dpad): four square buttons in
// a 3x3 grid of --k cells. A touch presses the button it starts on and keeps it while the finger
// slides (no change of direction, like the 3DS pointer capture); the centre and the corners do
// nothing; diagonals take two fingers. The directions go to the game as MZ Input keys.
export const DPAD_DIRS = [
  { name: 'up', cls: 'north', arrow: '↑', label: '上' },
  { name: 'left', cls: 'west', arrow: '←', label: '左' },
  { name: 'right', cls: 'east', arrow: '→', label: '右' },
  { name: 'down', cls: 'south', arrow: '↓', label: '下' },
];
// --k of the 3DS touch controls (gaemboy3ds-ui.css #touch-controls) for a w x h screen: portrait
// and tablets size the pad from the width and the height left under the screens; landscape phones
// use 8vh. rpgmz.html sets the same --k in CSS (with the safe areas) and the pad reads it.
export function unitOf(w, h, safe = { top: 0, bottom: 0 }) {
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  if (w > h && h <= 520) return clamp(h * 0.08, 28, 40);
  const left = h - (safe.top + 12) - Math.max(6, safe.bottom) - (Math.min(w, 560) - 16) * 1.2 - 66;
  return clamp(Math.min((w - 124) / 6, left / 5.1), 28, 46);
}
// The menu button (≡ of rpgmz.html): placed by CSS like the 3DS play screen's menu button; the
// layout only keeps the user's offset ({x, y} in screen fractions) and size, per orientation.
export const MENU = { id: 'menu', name: 'メニューボタン' };
// The home button (＜ of rpgmz.html): the 3DS play screen's back button, at the left end of the
// same top bar; adjusted the same way as the menu button.
export const HOME = { id: 'home', name: 'ホームボタン' };
const FIXED_IDS = new Set([MENU.id, HOME.id]);

// MZ Input names with display names (Input.keyMapper and Input.gamepadMapper of rmmz_core.js).
// Names a plugin adds to keyMapper are offered too, under their own name (see inputChoices).
export const INPUT_KEYS = [
  { name: 'ok', label: '決定' },
  { name: 'escape', label: 'キャンセル／メニュー' },
  { name: 'cancel', label: 'キャンセル（ゲームパッド）' },
  { name: 'menu', label: 'メニュー' },
  { name: 'shift', label: 'ダッシュ（Shift）' },
  { name: 'pageup', label: '前へ（PageUp）' },
  { name: 'pagedown', label: '次へ（PageDown）' },
  { name: 'up', label: '上' },
  { name: 'down', label: '下' },
  { name: 'left', label: '左' },
  { name: 'right', label: '右' },
  { name: 'control', label: 'Ctrl' },
  { name: 'tab', label: 'Tab' },
  { name: 'debug', label: 'デバッグ（F9）' },
];

// Keyboard keys offered in the list (others: "press the key" on a keyboard).
export const KEYBOARD_KEYS = [
  ...[...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map((c) => ({ code: `Key${c}`, key: c.toLowerCase(), keyCode: c.charCodeAt(0), label: c })),
  ...[...'0123456789'].map((c) => ({ code: `Digit${c}`, key: c, keyCode: c.charCodeAt(0), label: c })),
  ...Array.from({ length: 12 }, (_, i) => ({ code: `F${i + 1}`, key: `F${i + 1}`, keyCode: 112 + i, label: `F${i + 1}` })),
  { code: 'Enter', key: 'Enter', keyCode: 13, label: 'Enter' },
  { code: 'Space', key: ' ', keyCode: 32, label: 'Space' },
  { code: 'Escape', key: 'Escape', keyCode: 27, label: 'Esc' },
  { code: 'Tab', key: 'Tab', keyCode: 9, label: 'Tab' },
  { code: 'Backspace', key: 'Backspace', keyCode: 8, label: 'BS' },
  { code: 'ShiftLeft', key: 'Shift', keyCode: 16, label: 'Shift' },
  { code: 'ControlLeft', key: 'Control', keyCode: 17, label: 'Ctrl' },
  { code: 'AltLeft', key: 'Alt', keyCode: 18, label: 'Alt' },
  { code: 'Insert', key: 'Insert', keyCode: 45, label: 'Ins' },
  { code: 'Delete', key: 'Delete', keyCode: 46, label: 'Del' },
  { code: 'Home', key: 'Home', keyCode: 36, label: 'Home' },
  { code: 'End', key: 'End', keyCode: 35, label: 'End' },
  { code: 'PageUp', key: 'PageUp', keyCode: 33, label: 'PgUp' },
  { code: 'PageDown', key: 'PageDown', keyCode: 34, label: 'PgDn' },
  { code: 'ArrowUp', key: 'ArrowUp', keyCode: 38, label: '↑' },
  { code: 'ArrowDown', key: 'ArrowDown', keyCode: 40, label: '↓' },
  { code: 'ArrowLeft', key: 'ArrowLeft', keyCode: 37, label: '←' },
  { code: 'ArrowRight', key: 'ArrowRight', keyCode: 39, label: '→' },
];

export const DEFAULT_BUTTONS = [
  { id: 'ok', label: '決定', key: { input: 'ok' } },
  { id: 'cancel', label: 'キャンセル', key: { input: 'escape' } },
  { id: 'dash', label: 'ダッシュ', key: { input: 'shift' } },
  { id: 'pageup', label: '◀ 前', key: { input: 'pageup' } },
  { id: 'pagedown', label: '次 ▶', key: { input: 'pagedown' } },
];

// Default places, in CSS px from a screen corner; w/h2 are the size at s = 1.
// Landscape (e.g. 852x393): the 816x624 game is about 514 px wide in the middle, so the D-pad goes
// in the left side bar and the other buttons in the right one. Portrait (393x852): the game is a
// 393x300 band in the middle; the buttons go below it, PageUp/PageDown above it.
export const DEFAULTS = {
  landscape: {
    dpad: { h: 'left', v: 'bottom', dx: 24, dy: 28, k: 3 }, // 3 x --k, like the 3DS D-pad
    ok: { h: 'right', v: 'bottom', dx: 22, dy: 92, w: 62, h2: 62 },
    cancel: { h: 'right', v: 'bottom', dx: 92, dy: 40, w: 56, h2: 56 },
    dash: { h: 'right', v: 'bottom', dx: 26, dy: 22, w: 54, h2: 54 },
    pageup: { h: 'right', v: 'top', dx: 82, dy: 14, w: 54, h2: 34 },
    pagedown: { h: 'right', v: 'top', dx: 20, dy: 14, w: 54, h2: 34 },
  },
  portrait: {
    dpad: { h: 'left', v: 'bottom', dx: 24, dy: 58, k: 3 },
    ok: { h: 'right', v: 'bottom', dx: 26, dy: 128, w: 66, h2: 66 },
    cancel: { h: 'right', v: 'bottom', dx: 104, dy: 74, w: 58, h2: 58 },
    dash: { h: 'right', v: 'bottom', dx: 30, dy: 44, w: 56, h2: 56 },
    // below the menu button (safe area + 12 to + 52 px; about 111 px on a notched iPhone)
    pageup: { h: 'right', v: 'top', dx: 84, dy: 124, w: 54, h2: 34 },
    pagedown: { h: 'right', v: 'top', dx: 22, dy: 124, w: 54, h2: 34 },
  },
};
const ADDED_SIZE = 58;
// Start places of added buttons (offsets from the screen centre, see placeOf).
const ADDED_SLOTS = {
  landscape: [{ x: 0.37, y: 0 }, { x: 0.44, y: -0.17 }, { x: 0.37, y: -0.17 }, { x: 0.44, y: 0 }],
  portrait: [{ x: -0.1, y: 0.22 }, { x: 0.1, y: 0.22 }, { x: 0.3, y: 0.22 }, { x: -0.3, y: 0.22 }],
};

const round = (v) => Math.round(v * 10000) / 10000;
const finite = (v, fallback) => (Number.isFinite(v) ? v : fallback);
const ID_RE = /^[a-z0-9_-]{1,24}$/;
const INPUT_RE = /^[A-Za-z0-9_]{1,24}$/;
const CODE_RE = /^[A-Za-z0-9]{1,24}$/;
const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const clip = (text, n) => [...String(text)].slice(0, n).join('');

export function normalizeKey(key) {
  if (!isObject(key)) return null;
  if (typeof key.input === 'string') return INPUT_RE.test(key.input) ? { input: key.input } : null;
  const code = typeof key.code === 'string' && CODE_RE.test(key.code) ? key.code : '';
  const name = typeof key.key === 'string' && key.key.length >= 1 && key.key.length <= 16 ? key.key : '';
  const keyCode = Number.isInteger(key.keyCode) && key.keyCode > 0 && key.keyCode < 256 ? key.keyCode : 0;
  if (!keyCode || (!code && !name)) return null;
  return { code, key: name, keyCode };
}

export function keyLabel(key) {
  if (!key) return '';
  if (key.input) return INPUT_KEYS.find((k) => k.name === key.input)?.label || key.input;
  const known = KEYBOARD_KEYS.find((k) => k.code === key.code || (!key.code && k.keyCode === key.keyCode));
  if (known) return known.label;
  return key.key === ' ' ? 'Space' : clip(key.key || key.code || `#${key.keyCode}`, LABEL_MAX);
}

// Short default label for a button pressing this key.
export function defaultLabel(key) {
  if (key?.input) return { ok: '決定', escape: 'キャンセル', cancel: 'キャンセル', menu: 'メニュー', shift: 'ダッシュ',
    pageup: '◀ 前', pagedown: '次 ▶', up: '↑', down: '↓', left: '←', right: '→', control: 'Ctrl', tab: 'Tab', debug: 'F9' }[key.input] || clip(key.input, LABEL_MAX);
  return keyLabel(key);
}

export function normalizeButtons(list) {
  if (!Array.isArray(list)) return null;
  const out = [];
  const seen = new Set([DPAD.id, ...FIXED_IDS]);
  for (const b of list) {
    if (out.length >= MAX_BUTTONS) break;
    if (!isObject(b) || typeof b.id !== 'string' || !ID_RE.test(b.id) || seen.has(b.id)) continue;
    const key = normalizeKey(b.key);
    if (!key) continue;
    seen.add(b.id);
    const label = typeof b.label === 'string' ? clip(b.label.replace(/\s+/g, ' ').trim(), LABEL_MAX) : '';
    out.push({ id: b.id, label: label || defaultLabel(key), key });
  }
  return out;
}

const sameButtons = (a, b) => JSON.stringify(a) === JSON.stringify(b);
export const buttonsOf = (layout) => layout.buttons || DEFAULT_BUTTONS;

export function normalizePcLayout(input) {
  let data = input;
  if (typeof data === 'string') {
    try { data = JSON.parse(data); } catch { data = null; }
  }
  const out = { version: LAYOUT_VERSION };
  // Unknown versions and non-objects are read as the defaults; a missing version is the current one.
  if (!isObject(data) || ![undefined, 1, LAYOUT_VERSION].includes(data.version)) return out;
  if (typeof data.visible === 'boolean') out.visible = data.visible;
  let buttons = DEFAULT_BUTTONS;
  if (data.version !== 1) {
    if (data.dpadVisible === false) out.dpadVisible = false;
    const list = normalizeButtons(data.buttons);
    if (list && !sameButtons(list, DEFAULT_BUTTONS)) buttons = out.buttons = list;
  }
  const ids = [DPAD.id, ...FIXED_IDS, ...buttons.map((b) => b.id)];
  for (const o of ORIENTATIONS) {
    const src = isObject(data[o]) ? data[o] : {};
    const items = {};
    for (const id of ids) {
      const v = src[id];
      if (!isObject(v)) continue;
      const x = Math.max(-1, Math.min(1, finite(Number(v.x), 0)));
      const y = Math.max(-1, Math.min(1, finite(Number(v.y), 0)));
      const s = Math.max(SCALE_MIN, Math.min(SCALE_MAX, finite(Number(v.s), 1)));
      if (x || y || s !== 1) items[id] = { x: round(x), y: round(y), s: round(s) };
    }
    if (Object.keys(items).length) out[o] = items;
  }
  return out;
}

// The per-game layouts as stored (invalid entries dropped).
export function readGameLayouts(storage = globalThis.localStorage) {
  let data = null;
  try { data = JSON.parse(storage?.getItem(PC_GAMES_KEY) || 'null'); } catch { data = null; }
  const out = {};
  if (!isObject(data)) return out;
  for (const [key, value] of Object.entries(data)) {
    if (GAME_KEY_RE.test(key) && isObject(value)) out[key] = value;
  }
  return out;
}
export const hasGameLayout = (gameKey, storage = globalThis.localStorage) =>
  !!gameKey && Object.hasOwn(readGameLayouts(storage), gameKey);

// gameKey: the game's own layout, or the shared start layout when it has none yet. Without a
// gameKey: the shared start layout.
export function loadPcLayout(storage = globalThis.localStorage, gameKey = '') {
  try {
    if (gameKey && GAME_KEY_RE.test(gameKey)) {
      const own = readGameLayouts(storage)[gameKey];
      if (own) return normalizePcLayout(own);
    }
    return normalizePcLayout(storage?.getItem(PC_LAYOUT_KEY) || null);
  } catch { return normalizePcLayout(null); }
}

// defaultVisible: what "visible" means when not stored (touch screen or not). With a gameKey the
// layout is the game's own (stored even when it is all defaults, so a reset game stays reset);
// without one it becomes the shared start layout of the games not adjusted yet.
export function savePcLayout(layout, defaultVisible = true, storage = globalThis.localStorage, gameKey = '') {
  const clean = normalizePcLayout({ ...layout, version: LAYOUT_VERSION });
  if (clean.visible === defaultVisible) delete clean.visible;
  try {
    if (gameKey) {
      if (!GAME_KEY_RE.test(gameKey)) return false;
      const games = readGameLayouts(storage);
      delete games[gameKey]; // most recent last: the oldest go first past MAX_GAME_LAYOUTS
      games[gameKey] = clean;
      const keys = Object.keys(games);
      for (const old of keys.slice(0, Math.max(0, keys.length - MAX_GAME_LAYOUTS))) delete games[old];
      storage.setItem(PC_GAMES_KEY, JSON.stringify(games));
      return true;
    }
    if (Object.keys(clean).length > 1) storage.setItem(PC_LAYOUT_KEY, JSON.stringify(clean));
    else storage.removeItem(PC_LAYOUT_KEY);
    return true;
  } catch { return false; }
}

export const orientationOf = (w, h) => (w >= h ? 'landscape' : 'portrait');

// Size of a button at s = 1: the default size for the default ids, a circle (short labels) or a
// pill (longer ones) for added buttons.
function baseOf(o, id, label = '', k = 40) {
  const d = DEFAULTS[o][id];
  if (d?.k) return { ...d, w: d.k * k, h2: d.k * k };
  if (d) return d;
  const long = [...label].length > 3;
  return { center: true, w: long ? 76 : ADDED_SIZE, h2: long ? 40 : ADDED_SIZE };
}

// Rectangle of one button on a w x h screen (CSS px), kept inside the screen.
export function placeOf(layout, id, w, h, label = buttonsOf(layout).find((b) => b.id === id)?.label, k = unitOf(w, h)) {
  const o = orientationOf(w, h);
  const d = baseOf(o, id, label, k);
  const v = layout[o]?.[id] || { x: 0, y: 0, s: 1 };
  const bw = d.w * v.s;
  const bh = d.h2 * v.s;
  // Base position, grown around the button's centre when resized.
  const cx = (d.center ? w / 2 : d.h === 'left' ? d.dx + d.w / 2 : w - d.dx - d.w / 2) + v.x * w;
  const cy = (d.center ? h / 2 : d.v === 'top' ? d.dy + d.h2 / 2 : h - d.dy - d.h2 / 2) + v.y * h;
  const left = Math.max(0, Math.min(w - bw, cx - bw / 2));
  const top = Math.max(0, Math.min(h - bh, cy - bh / 2));
  return { left, top, width: bw, height: bh };
}

// ---------------------------------------------------------------- layout edits (pure)
export function addButton(layout, { key = { input: 'ok' }, label, id } = {}) {
  const buttons = buttonsOf(layout);
  if (buttons.length >= MAX_BUTTONS) return { layout, id: null };
  const used = new Set([DPAD.id, ...FIXED_IDS, ...buttons.map((b) => b.id)]);
  let n = buttons.length + 1;
  while (!id || used.has(id)) id = `b${n++}`;
  const next = { ...layout, buttons: [...buttons, { id, label: label || defaultLabel(key), key }] };
  // Added buttons start in free space off the game picture (iPhone sized screens): the right side
  // bar between the default buttons in landscape, the band below the game in portrait.
  const slot = (buttons.length - DEFAULT_BUTTONS.length + 4 * MAX_BUTTONS) % 4;
  const start = { landscape: ADDED_SLOTS.landscape[slot], portrait: ADDED_SLOTS.portrait[slot] };
  for (const o of ORIENTATIONS) next[o] = { ...(layout[o] || {}), [id]: { ...start[o], s: 1 } };
  return { layout: normalizePcLayout(next), id };
}

export function removeButton(layout, id) {
  if (id === DPAD.id || FIXED_IDS.has(id)) return normalizePcLayout(layout);
  const next = { ...layout, buttons: buttonsOf(layout).filter((b) => b.id !== id) };
  for (const o of ORIENTATIONS) {
    if (!layout[o]) continue;
    next[o] = { ...layout[o] };
    delete next[o][id];
  }
  return normalizePcLayout(next);
}

export function updateButton(layout, id, changes) {
  const buttons = buttonsOf(layout).map((b) => {
    if (b.id !== id) return b;
    const key = changes.key ? normalizeKey(changes.key) || b.key : b.key;
    let label = changes.label !== undefined ? changes.label : b.label;
    // A label still showing the old key's default follows the new key.
    if (changes.key && changes.label === undefined && b.label === defaultLabel(b.key)) label = defaultLabel(key);
    return { id, label, key };
  });
  return normalizePcLayout({ ...layout, buttons });
}

// Everything back to the defaults (buttons, places, D-pad); "show the buttons" is kept.
export function resetLayout(layout) {
  return normalizePcLayout(typeof layout.visible === 'boolean' ? { visible: layout.visible } : {});
}

// Input names for the key list: the known ones, then names the game's own keyMapper adds.
export function inputChoices(input) {
  const names = new Set(INPUT_KEYS.map((k) => k.name));
  const extra = [];
  for (const map of [input?.keyMapper, input?.gamepadMapper]) {
    for (const name of Object.values(map || {})) {
      if (typeof name === 'string' && INPUT_RE.test(name) && !names.has(name)) { names.add(name); extra.push({ name, label: name }); }
    }
  }
  return [...INPUT_KEYS, ...extra];
}

// MZ Input names a button holds while pressed.
export function heldNames(key, input) {
  if (key.input) return [key.input];
  const mapped = input?.keyMapper?.[key.keyCode];
  return typeof mapped === 'string' ? [mapped] : [];
}

// ---------------------------------------------------------------- page side
// getWindow: returns the game's window (or null before it is loaded).
// CSS for the menu or home button's user offset and size (like the 3DS layout editor: translate + scale).
export function menuStyle(layout, w, h, id = MENU.id) {
  const v = layout[orientationOf(w, h)]?.[id];
  return {
    translate: v && (v.x || v.y) ? `${(v.x * w).toFixed(1)}px ${(v.y * h).toFixed(1)}px` : '',
    scale: v && v.s !== 1 ? String(v.s) : '',
  };
}

export function initPcPad({ root, menu = null, home = null, gameKey = '', getWindow, coarse = matchMedia('(pointer: coarse)').matches, onChange = () => {} }) {
  let layout = loadPcLayout(globalThis.localStorage, gameKey);
  const fixed = new Map([[MENU.id, menu], [HOME.id, home]].filter(([, el]) => el));
  let editing = false;
  let selected = null;
  const held = new Map(); // pointerId -> { names: Set, key?, el }
  const elements = new Map();
  const touched = new Set(); // Input names this pad has written
  const visible = () => layout.visible ?? coarse;
  const gameInput = () => { try { return getWindow()?.Input || null; } catch { return null; } };

  // MZ clears Input when its frame loses focus (a touch on these buttons can do that), so held
  // keys are written again every 50 ms until released.
  let timer = 0;
  function setKeys() {
    const input = gameInput();
    if (input?._currentState) {
      const down = new Set([...held.values()].flatMap((h) => [...h.names]));
      for (const k of down) touched.add(k);
      for (const k of touched) input._currentState[k] = down.has(k);
    }
    if (held.size && !timer) timer = setInterval(setKeys, 50);
    else if (!held.size && timer) { clearInterval(timer); timer = 0; }
  }
  function sendKey(type, key) {
    let win;
    try { win = getWindow(); } catch { win = null; }
    if (!win?.document) return;
    const event = new win.KeyboardEvent(type, { key: key.key, code: key.code, bubbles: true, cancelable: true });
    for (const prop of ['keyCode', 'which']) Object.defineProperty(event, prop, { get: () => key.keyCode });
    (win.document.activeElement || win.document.body || win.document).dispatchEvent(event);
  }
  function release(pointerId) {
    const h = held.get(pointerId);
    if (!h) return;
    held.delete(pointerId);
    if (h.key) sendKey('keyup', h.key);
    if (h.el && ![...held.values()].some((o) => o.el === h.el)) h.el.classList.remove('pressed');
    setKeys();
  }
  function releaseAll() {
    for (const id of [...held.keys()]) release(id);
    for (const el of root.querySelectorAll('.pressed')) el.classList.remove('pressed');
  }

  function build(def) {
    const isDpad = def.id === DPAD.id;
    const el = document.createElement('div');
    el.className = `pad-button pad-${isDpad ? 'dpad dpad' : def.id}`;
    el.dataset.id = def.id;
    el.setAttribute('role', isDpad ? 'group' : 'button');
    el.setAttribute('aria-label', isDpad ? DPAD.name : def.label);
    if (isDpad) {
      for (const d of DPAD_DIRS) {
        const dir = document.createElement('span');
        dir.className = `dir ${d.cls}`;
        dir.dataset.dir = d.name;
        dir.setAttribute('role', 'button');
        dir.setAttribute('aria-label', d.label);
        dir.textContent = d.arrow;
        el.append(dir);
      }
    } else el.textContent = def.label;
    root.append(el);
    elements.set(def.id, el);

    const press = (event) => {
      if (isDpad) {
        const dir = event.target.closest?.('[data-dir]');
        if (!dir || !el.contains(dir)) return; // the centre and the corners: nothing, like the 3DS
        held.set(event.pointerId, { names: new Set([dir.dataset.dir]), el: dir });
        dir.classList.add('pressed');
      } else {
        const key = def.key.input ? null : def.key;
        held.set(event.pointerId, { names: new Set(heldNames(def.key, gameInput())), key, el });
        if (key) sendKey('keydown', key);
        el.classList.add('pressed');
      }
      setKeys();
    };
    el.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      try { el.setPointerCapture?.(event.pointerId); } catch { /* pointer already gone: no capture */ }
      if (editing) { startDrag(def.id, el, event); return; }
      if (held.has(event.pointerId)) release(event.pointerId);
      press(event);
    });
    const up = (event) => {
      if (editing) return;
      release(event.pointerId);
    };
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener('lostpointercapture', up);
    el.addEventListener('contextmenu', (event) => event.preventDefault());
  }
  // The menu and home buttons: do their job normally (the page's click handlers), moved while adjusting.
  for (const [id, el] of fixed) {
    el.addEventListener('pointerdown', (event) => {
      if (!editing) return;
      event.preventDefault();
      try { el.setPointerCapture?.(event.pointerId); } catch { /* pointer already gone */ }
      startDrag(id, el, event);
    });
    el.addEventListener('click', (event) => { if (editing) event.stopImmediatePropagation(); }, true);
  }
  function rebuild() {
    releaseAll();
    for (const el of elements.values()) el.remove();
    elements.clear();
    build(DPAD);
    for (const def of buttonsOf(layout)) build(def);
    if (selected && !elements.has(selected)) selected = null;
    apply();
  }

  // ------------------------------------------------ adjusting (drag to move, slider to resize)
  let drag = null;
  function startDrag(id, el, event) {
    select(id);
    const w = innerWidth, h = innerHeight, o = orientationOf(w, h);
    const v = layout[o]?.[id] || { x: 0, y: 0, s: 1 };
    drag = { id, el, o, x0: event.clientX, y0: event.clientY, v: { ...v }, w, h, pointerId: event.pointerId };
    el.addEventListener('pointermove', onDrag);
    el.addEventListener('pointerup', endDrag, { once: true });
    el.addEventListener('pointercancel', endDrag, { once: true });
  }
  function onDrag(event) {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const { o, id, v, w, h } = drag;
    layout[o] = { ...(layout[o] || {}), [id]: { ...v, x: v.x + (event.clientX - drag.x0) / w, y: v.y + (event.clientY - drag.y0) / h } };
    apply();
  }
  function endDrag() {
    if (!drag) return;
    drag.el.removeEventListener('pointermove', onDrag);
    if (fixed.has(drag.id)) {
      // keep the menu / home button on the screen
      const r = drag.el.getBoundingClientRect();
      const dx = r.left < 0 ? -r.left : r.right > drag.w ? drag.w - r.right : 0;
      const dy = r.top < 0 ? -r.top : r.bottom > drag.h ? drag.h - r.bottom : 0;
      const v = layout[drag.o][drag.id];
      if (dx || dy) layout[drag.o] = { ...layout[drag.o], [drag.id]: { ...v, x: v.x + dx / drag.w, y: v.y + dy / drag.h } };
    }
    drag = null;
    commit(normalizePcLayout(layout));
  }
  function save() { savePcLayout(layout, coarse, globalThis.localStorage, gameKey); }
  // Stores a changed layout; rebuilds the buttons when their set or labels changed.
  function commit(next, rebuildButtons = false) {
    layout = next;
    save();
    if (rebuildButtons) rebuild(); else apply();
    notify();
  }
  const definition = (id) => (id === DPAD.id ? DPAD : id === MENU.id ? MENU : id === HOME.id ? HOME : buttonsOf(layout).find((b) => b.id === id) || null);
  function notify() {
    onChange({ editing, selected, button: selected ? definition(selected) : null, scale: scaleOf(selected),
      dpadVisible: layout.dpadVisible !== false, count: buttonsOf(layout).length });
  }
  function select(id) {
    selected = id;
    for (const [k, el] of elements) el.classList.toggle('selected', editing && k === id);
    for (const [k, el] of fixed) el.classList.toggle('selected', editing && k === id);
    notify();
  }
  const scaleOf = (id) => (id ? layout[orientationOf(innerWidth, innerHeight)]?.[id]?.s ?? 1 : 1);

  // --k of rpgmz.html (the 3DS pad unit, with the safe areas), measured on a probe element
  const probe = document.createElement('div');
  probe.className = 'pad-unit';
  root.append(probe);
  const unit = () => probe.getBoundingClientRect().width || unitOf(innerWidth, innerHeight);
  function apply() {
    const w = innerWidth, h = innerHeight;
    const k = unit();
    root.hidden = !visible() && !editing;
    root.classList.toggle('editing', editing);
    for (const [id, el] of elements) {
      const def = definition(id);
      const p = placeOf(layout, id, w, h, def?.label, k);
      const chars = Math.max(1, [...(def?.label || '')].length);
      el.hidden = id === DPAD.id && layout.dpadVisible === false && !editing;
      el.classList.toggle('off', id === DPAD.id && layout.dpadVisible === false);
      el.classList.toggle('pill', id !== DPAD.id && p.width > p.height * 1.2);
      Object.assign(el.style, { left: `${p.left}px`, top: `${p.top}px`, width: `${p.width}px`, height: `${p.height}px` });
      if (id === DPAD.id) el.style.setProperty('--s', String(p.width / (3 * k))); // the user's size
      // Long labels shrink to stay on one line inside the button.
      else el.style.fontSize = `${Math.round(Math.min(Math.min(p.width, p.height) * 0.4, (p.width * 0.8) / chars))}px`;
      el.classList.toggle('selected', editing && id === selected);
    }
    for (const [id, el] of fixed) {
      Object.assign(el.style, menuStyle(layout, w, h, id));
      el.classList.toggle('editing', editing);
      el.classList.toggle('selected', editing && selected === id);
    }
  }
  addEventListener('resize', () => { releaseAll(); apply(); notify(); });
  addEventListener('blur', releaseAll);
  document.addEventListener('visibilitychange', releaseAll);
  rebuild();

  return {
    get visible() { return visible(); },
    get editing() { return editing; },
    get selected() { return selected; },
    setVisible(on) {
      layout = { ...layout, visible: !!on };
      save();
      releaseAll();
      apply();
    },
    enter() { editing = true; releaseAll(); apply(); select(selected || buttonsOf(layout)[0]?.id || DPAD.id); },
    exit() { editing = false; commit(normalizePcLayout(layout)); select(null); },
    select,
    setScale(s) {
      if (!selected) return;
      const o = orientationOf(innerWidth, innerHeight);
      const v = layout[o]?.[selected] || { x: 0, y: 0, s: 1 };
      commit(normalizePcLayout({ ...layout, [o]: { ...(layout[o] || {}), [selected]: { ...v, s } } }));
    },
    add(options) {
      const r = addButton(layout, options);
      if (!r.id) return null;
      commit(r.layout, true);
      select(r.id);
      return r.id;
    },
    remove(id = selected) {
      if (!id || id === DPAD.id || FIXED_IDS.has(id)) return;
      commit(removeButton(layout, id), true);
      select(buttonsOf(layout)[0]?.id || DPAD.id);
    },
    update(id, changes) {
      if (!id || id === DPAD.id || FIXED_IDS.has(id)) return;
      commit(updateButton(layout, id, changes), true);
      select(id);
    },
    setDpadVisible(on) {
      const next = { ...layout };
      if (on) delete next.dpadVisible; else next.dpadVisible = false;
      commit(normalizePcLayout(next));
    },
    // This game's layout becomes the start layout of the PC games not adjusted yet.
    makeDefault() { return savePcLayout(layout, coarse, globalThis.localStorage); },
    reset() { commit(resetLayout(layout), true); select(buttonsOf(layout)[0]?.id || DPAD.id); },
    inputChoices: () => inputChoices(gameInput()),
    releaseAll,
    layout: () => layout,
  };
}
