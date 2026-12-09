// Virtual buttons for PC games (RPG Maker MZ, rpgmz.html): translucent buttons over the play screen
// that hold MZ's own Input keys (ok, escape, shift, pageup, pagedown, arrows) while pressed. Touching
// the game itself still works as before (the buttons sit in a layer that lets other touches through).
//
// Layout: one layout for every PC game, stored under its own localStorage key; the 3DS layout
// (gaemboy3ds-layout.js, gb3ds-touch-layout-v1) is never read or written here.
//   { "version": 1, "visible": false?, "landscape": { "<id>": { "x", "y", "s" } }, "portrait": { ... } }
//   x, y: offset from the default position as a fraction of the screen width / height; s: size.
//   Landscape and portrait are kept apart: the free space around the game differs (side bars vs.
//   top and bottom bars). Only changed items are stored; "visible" only when it differs from the
//   default (shown on touch screens, hidden with a mouse).
export const PC_LAYOUT_KEY = 'gb3ds-touch-layout-pc-v1';
export const SCALE_MIN = 0.6;
export const SCALE_MAX = 1.6;
export const ORIENTATIONS = ['landscape', 'portrait'];

// key: MZ Input names held while pressed (the D-pad picks one or two of its four).
export const BUTTONS = [
  { id: 'dpad', name: '十字キー', keys: ['up', 'down', 'left', 'right'] },
  { id: 'ok', name: '決定', label: '決定', keys: ['ok'] },
  { id: 'cancel', name: 'キャンセル／メニュー', label: 'キャンセル', keys: ['escape'] },
  { id: 'dash', name: 'ダッシュ', label: 'ダッシュ', keys: ['shift'] },
  { id: 'pageup', name: '前へ（PageUp）', label: '◀ 前', keys: ['pageup'] },
  { id: 'pagedown', name: '次へ（PageDown）', label: '次 ▶', keys: ['pagedown'] },
];
export const BUTTON_IDS = BUTTONS.map((b) => b.id);

// Default places, in CSS px from a screen corner; w/h are the button's size at s = 1.
// Landscape (e.g. 852x393): the 816x624 game is about 514 px wide in the middle, so the D-pad goes
// in the left side bar and the other buttons in the right one. Portrait (393x852): the game is a
// 393x300 band in the middle; the buttons go below it, PageUp/PageDown above it.
export const DEFAULTS = {
  landscape: {
    dpad: { h: 'left', v: 'bottom', dx: 24, dy: 28, w: 124, h2: 124 },
    ok: { h: 'right', v: 'bottom', dx: 22, dy: 92, w: 62, h2: 62 },
    cancel: { h: 'right', v: 'bottom', dx: 92, dy: 40, w: 56, h2: 56 },
    dash: { h: 'right', v: 'bottom', dx: 26, dy: 22, w: 54, h2: 54 },
    pageup: { h: 'right', v: 'top', dx: 82, dy: 14, w: 54, h2: 34 },
    pagedown: { h: 'right', v: 'top', dx: 20, dy: 14, w: 54, h2: 34 },
  },
  portrait: {
    dpad: { h: 'left', v: 'bottom', dx: 24, dy: 58, w: 136, h2: 136 },
    ok: { h: 'right', v: 'bottom', dx: 26, dy: 128, w: 66, h2: 66 },
    cancel: { h: 'right', v: 'bottom', dx: 104, dy: 74, w: 58, h2: 58 },
    dash: { h: 'right', v: 'bottom', dx: 30, dy: 44, w: 56, h2: 56 },
    pageup: { h: 'right', v: 'top', dx: 84, dy: 68, w: 54, h2: 34 },
    pagedown: { h: 'right', v: 'top', dx: 22, dy: 68, w: 54, h2: 34 },
  },
};

const round = (v) => Math.round(v * 10000) / 10000;
const finite = (v, fallback) => (Number.isFinite(v) ? v : fallback);

export function normalizePcLayout(input) {
  let data = input;
  if (typeof data === 'string') {
    try { data = JSON.parse(data); } catch { data = null; }
  }
  const out = { version: 1 };
  if (data && typeof data === 'object' && typeof data.visible === 'boolean') out.visible = data.visible;
  for (const o of ORIENTATIONS) {
    const src = data && typeof data === 'object' && data[o] && typeof data[o] === 'object' ? data[o] : {};
    const items = {};
    for (const id of BUTTON_IDS) {
      const v = src[id];
      if (!v || typeof v !== 'object') continue;
      const x = Math.max(-1, Math.min(1, finite(Number(v.x), 0)));
      const y = Math.max(-1, Math.min(1, finite(Number(v.y), 0)));
      const s = Math.max(SCALE_MIN, Math.min(SCALE_MAX, finite(Number(v.s), 1)));
      if (x || y || s !== 1) items[id] = { x: round(x), y: round(y), s: round(s) };
    }
    if (Object.keys(items).length) out[o] = items;
  }
  return out;
}

export function loadPcLayout(storage = globalThis.localStorage) {
  try { return normalizePcLayout(storage?.getItem(PC_LAYOUT_KEY) || null); } catch { return normalizePcLayout(null); }
}

// defaultVisible: what "visible" means when not stored (touch screen or not).
export function savePcLayout(layout, defaultVisible = true, storage = globalThis.localStorage) {
  const clean = normalizePcLayout(layout);
  if (clean.visible === defaultVisible) delete clean.visible;
  try {
    if (Object.keys(clean).length > 1) storage.setItem(PC_LAYOUT_KEY, JSON.stringify(clean));
    else storage.removeItem(PC_LAYOUT_KEY);
    return true;
  } catch { return false; }
}

export const orientationOf = (w, h) => (w >= h ? 'landscape' : 'portrait');

// Rectangle of one button on a w x h screen (CSS px), kept inside the screen.
export function placeOf(layout, id, w, h) {
  const o = orientationOf(w, h);
  const d = DEFAULTS[o][id];
  const v = layout[o]?.[id] || { x: 0, y: 0, s: 1 };
  const bw = d.w * v.s;
  const bh = d.h2 * v.s;
  // Default corner position, grown around the button's centre when resized.
  const cx = (d.h === 'left' ? d.dx + d.w / 2 : w - d.dx - d.w / 2) + v.x * w;
  const cy = (d.v === 'top' ? d.dy + d.h2 / 2 : h - d.dy - d.h2 / 2) + v.y * h;
  const left = Math.max(0, Math.min(w - bw, cx - bw / 2));
  const top = Math.max(0, Math.min(h - bh, cy - bh / 2));
  return { left, top, width: bw, height: bh };
}

// D-pad: direction(s) for a touch at (dx, dy) from the centre of a pad of radius r. A small dead
// zone in the middle; diagonals when the angle is within 22.5° of one.
export function dpadKeys(dx, dy, r) {
  const dist = Math.hypot(dx, dy);
  if (dist < r * 0.2) return [];
  const angle = (Math.atan2(dy, dx) * 180) / Math.PI; // 0 = right, 90 = down
  const keys = [];
  const near = (a, target) => Math.abs(((a - target + 540) % 360) - 180) <= 67.5;
  if (near(angle, 0)) keys.push('right');
  if (near(angle, 180)) keys.push('left');
  if (near(angle, 90)) keys.push('down');
  if (near(angle, -90)) keys.push('up');
  return keys;
}

// ---------------------------------------------------------------- page side
// getInput: returns the game's Input object (or null before it is loaded).
export function initPcPad({ root, getInput, coarse = matchMedia('(pointer: coarse)').matches, onChange = () => {} }) {
  let layout = loadPcLayout();
  let editing = false;
  let selected = null;
  const held = new Map(); // pointerId -> Set of keys
  const elements = new Map();
  const visible = () => layout.visible ?? coarse;

  // MZ clears Input when its frame loses focus (a touch on these buttons can do that), so held
  // keys are written again every 50 ms until released.
  let timer = 0;
  function setKeys() {
    const input = getInput();
    if (input?._currentState) {
      const down = new Set([...held.values()].flatMap((s) => [...s]));
      for (const b of BUTTONS) for (const k of b.keys) input._currentState[k] = down.has(k);
    }
    if (held.size && !timer) timer = setInterval(setKeys, 50);
    else if (!held.size && timer) { clearInterval(timer); timer = 0; }
  }
  function release(pointerId) {
    if (held.delete(pointerId)) setKeys();
  }
  function releaseAll() {
    held.clear();
    setKeys();
    for (const el of elements.values()) el.classList.remove('pressed');
    for (const el of root.querySelectorAll('.dpad span')) el.classList.remove('on');
  }

  for (const b of BUTTONS) {
    const el = document.createElement('div');
    el.className = `pad-button pad-${b.id}`;
    el.dataset.id = b.id;
    el.setAttribute('role', 'button');
    el.setAttribute('aria-label', b.name);
    if (b.id === 'dpad') {
      el.classList.add('dpad');
      el.innerHTML = '<span class="up"></span><span class="down"></span><span class="left"></span><span class="right"></span>';
    } else {
      el.textContent = b.label;
    }
    root.append(el);
    elements.set(b.id, el);

    const press = (event) => {
      if (b.id === 'dpad') {
        const r = el.getBoundingClientRect();
        const keys = dpadKeys(event.clientX - (r.left + r.width / 2), event.clientY - (r.top + r.height / 2), r.width / 2);
        held.set(event.pointerId, new Set(keys));
        for (const s of el.querySelectorAll('span')) s.classList.toggle('on', keys.includes(s.className.split(' ')[0]));
      } else {
        held.set(event.pointerId, new Set(b.keys));
        el.classList.add('pressed');
      }
      setKeys();
    };
    el.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      try { el.setPointerCapture?.(event.pointerId); } catch { /* pointer already gone: no capture */ }
      if (editing) { startDrag(b.id, el, event); return; }
      press(event);
    });
    el.addEventListener('pointermove', (event) => {
      if (!editing && b.id === 'dpad' && held.has(event.pointerId)) press(event);
    });
    const up = (event) => {
      if (editing) return;
      release(event.pointerId);
      if (b.id === 'dpad') { if (![...held.keys()].length) for (const s of el.querySelectorAll('span')) s.classList.remove('on'); } else el.classList.remove('pressed');
    };
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener('lostpointercapture', up);
    el.addEventListener('contextmenu', (event) => event.preventDefault());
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
    drag = null;
    layout = normalizePcLayout(layout);
    savePcLayout(layout, coarse);
    apply();
  }
  function select(id) {
    selected = id;
    for (const [k, el] of elements) el.classList.toggle('selected', editing && k === id);
    onChange({ editing, selected, scale: scaleOf(id) });
  }
  const scaleOf = (id) => (id ? layout[orientationOf(innerWidth, innerHeight)]?.[id]?.s ?? 1 : 1);

  const labelLength = (id) => [...(BUTTONS.find((b) => b.id === id)?.label || '')].length;
  function apply() {
    const w = innerWidth, h = innerHeight;
    root.hidden = !visible() && !editing;
    root.classList.toggle('editing', editing);
    for (const [id, el] of elements) {
      const p = placeOf(layout, id, w, h);
      Object.assign(el.style, { left: `${p.left}px`, top: `${p.top}px`, width: `${p.width}px`, height: `${p.height}px`,
        // Long labels (キャンセル) shrink to stay on one line inside the circle.
        fontSize: `${Math.round(Math.min(Math.min(p.width, p.height) * 0.27, (p.width * 0.8) / Math.max(1, labelLength(id))))}px` });
    }
  }
  addEventListener('resize', () => { releaseAll(); apply(); });
  addEventListener('blur', releaseAll);
  document.addEventListener('visibilitychange', releaseAll);
  apply();

  return {
    get visible() { return visible(); },
    get editing() { return editing; },
    setVisible(on) {
      layout = { ...layout, visible: !!on };
      savePcLayout(layout, coarse);
      releaseAll();
      apply();
    },
    enter() { editing = true; releaseAll(); select(selected || 'ok'); apply(); },
    exit() { editing = false; layout = normalizePcLayout(layout); savePcLayout(layout, coarse); select(null); apply(); },
    setScale(s) {
      if (!selected) return;
      const o = orientationOf(innerWidth, innerHeight);
      const v = layout[o]?.[selected] || { x: 0, y: 0, s: 1 };
      layout[o] = { ...(layout[o] || {}), [selected]: { ...v, s } };
      layout = normalizePcLayout({ ...layout, visible: layout.visible });
      savePcLayout(layout, coarse);
      apply();
    },
    // Back to the default places for the current orientation (the other one is kept).
    reset() {
      const o = orientationOf(innerWidth, innerHeight);
      layout = { ...layout };
      delete layout[o];
      savePcLayout(layout, coarse);
      select(selected);
      apply();
    },
    releaseAll,
    layout: () => layout,
  };
}
