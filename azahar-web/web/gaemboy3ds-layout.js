// "ボタン配置を調整": the player drags every on-screen control of the play screen to where they want it.
// Offsets are stored relative to the play area (#game-view): x as a fraction of its width, y of its
// height, so a layout survives other screen sizes and Safari's toolbar changes. Only this one
// localStorage key is used; saves, games and the library are never touched.
//
// Stored / copied JSON (version 1):
//   { "version": 1, "basis": "game-view", "viewport": { "w": 393, "h": 852 },
//     "safeTop": 59, "safeBottom": 34,
//     "items": { "L": { "x": 0, "y": -0.0123, "s": 1 }, ..., "face": { ... } } }
//   x, y: offset from the default position (fraction of the play area), s: size factor (1 = default).
//   face: A・B・X・Y move and resize as one group (like the D-pad).
//   safeTop / safeBottom: the device's safe areas in px when the value was copied (for reference).
//   options: { cstick, combine, pad } — show the right slide pad (C stick); put the D-pad and the
//   left slide pad in one place (the D-pad's) with a button that switches between them; which of
//   the two is shown ('dpad' | 'stick', remembered). Stored only when not the defaults
//   { cstick: true, combine: false, pad: 'dpad' }; the copied JSON always lists them.
// The space above the toolbar is fixed (safe area + 12 px, see --play-top in the CSS); an older
// "topGap" in stored data is ignored, and older separate A/B/X/Y offsets become the group's.
export const LAYOUT_KEY = 'gb3ds-touch-layout-v1';
export const ITEMS = [
  ['back', '戻るボタン'], ['menu', 'メニューボタン'],
  ['L', 'L'], ['ZL', 'ZL'], ['R', 'R'], ['ZR', 'ZR'],
  ['lstick', 'スライドパッド'], ['cstick', 'Cスティック'], ['dpad', '十字キー'],
  ['select', 'セレクト'], ['start', 'スタート'], ['face', 'A・B・X・Y'],
  ['padToggle', '切り替えボタン（十字⇄パッド）'],
];
export const DEFAULT_OPTIONS = Object.freeze({ cstick: true, combine: false, pad: 'dpad' });
export const FACE_KEYS = ['A', 'B', 'X', 'Y'];
export const ITEM_NAMES = Object.fromEntries(ITEMS);
export const SCALE_MIN = 0.6;
export const SCALE_MAX = 1.6;

const round = (v) => Math.round(v * 10000) / 10000;
const finite = (v, fallback) => (Number.isFinite(v) ? v : fallback);

// Accepts anything (stored text, pasted JSON) and returns a clean layout: unknown keys dropped,
// offsets limited to the play area, sizes to SCALE_MIN..SCALE_MAX.
export function normalizeLayout(input) {
  let data = input;
  if (typeof data === 'string') {
    try { data = JSON.parse(data); } catch { data = null; }
  }
  const items = {};
  const source = data && typeof data === 'object' && data.items && typeof data.items === 'object' ? data.items : {};
  const read = (v) => (v && typeof v === 'object' ? v : null);
  // Older layouts moved A/B/X/Y one by one: the group takes their average (missing ones count as
  // not moved), so a diamond moved as a whole stays where it was.
  const legacy = FACE_KEYS.map((k) => read(source[k]));
  const faceSource = read(source.face) || (legacy.some(Boolean) ? {
    x: legacy.reduce((t, v) => t + finite(Number(v?.x), 0), 0) / 4,
    y: legacy.reduce((t, v) => t + finite(Number(v?.y), 0), 0) / 4,
    s: legacy.reduce((t, v) => t + finite(Number(v?.s), 1), 0) / 4,
  } : null);
  for (const [key] of ITEMS) {
    const v = key === 'face' ? faceSource : source[key];
    if (!v || typeof v !== 'object') continue;
    const x = Math.max(-1, Math.min(1, finite(Number(v.x), 0)));
    const y = Math.max(-1, Math.min(1, finite(Number(v.y), 0)));
    const s = Math.max(SCALE_MIN, Math.min(SCALE_MAX, finite(Number(v.s), 1)));
    if (x || y || s !== 1) items[key] = { x: round(x), y: round(y), s: round(s) };
  }
  const options = normalizeOptions(data && typeof data === 'object' ? data.options : null);
  const changed = Object.keys(DEFAULT_OPTIONS).filter((k) => options[k] !== DEFAULT_OPTIONS[k]);
  return changed.length ? { version: 1, items, options: Object.fromEntries(changed.map((k) => [k, options[k]])) } : { version: 1, items };
}

// Older data has no options: the defaults fill in.
export function normalizeOptions(input) {
  const o = input && typeof input === 'object' ? input : {};
  return {
    cstick: typeof o.cstick === 'boolean' ? o.cstick : DEFAULT_OPTIONS.cstick,
    combine: typeof o.combine === 'boolean' ? o.combine : DEFAULT_OPTIONS.combine,
    pad: o.pad === 'stick' ? 'stick' : 'dpad',
  };
}
export const optionsOf = (layout) => normalizeOptions(layout.options);

const isEmpty = (layout) => !Object.keys(layout.items).length && !layout.options;

// extra: { safeTop, safeBottom } in px on this screen (for reference).
export function serializeLayout(layout, viewport, extra = {}) {
  const items = {};
  for (const [key] of ITEMS) {
    const v = layout.items[key] || { x: 0, y: 0, s: 1 };
    items[key] = { x: round(v.x), y: round(v.y), s: round(v.s) };
  }
  const px = (v) => (Number.isFinite(v) ? Math.round(v) : undefined);
  return JSON.stringify({ version: 1, basis: 'game-view',
    viewport: viewport ? { w: Math.round(viewport.w), h: Math.round(viewport.h) } : undefined,
    safeTop: px(extra.safeTop), safeBottom: px(extra.safeBottom), options: optionsOf(layout), items }, null, 1);
}

// Shapes are { left, top, right, bottom, round }; round shapes are treated as circles (or ellipses
// approximated by their inner circle) so the ABXY diamond does not count its empty box corners.
function circle(r) {
  return { cx: (r.left + r.right) / 2, cy: (r.top + r.bottom) / 2, r: Math.min(r.right - r.left, r.bottom - r.top) / 2 };
}
export function shapesOverlap(a, b, tolerance = 1) {
  if (a.round && b.round) {
    const p = circle(a), q = circle(b);
    return Math.hypot(p.cx - q.cx, p.cy - q.cy) < p.r + q.r - tolerance;
  }
  if (a.round || b.round) {
    const c = circle(a.round ? a : b), r = a.round ? b : a;
    const nx = Math.max(r.left, Math.min(c.cx, r.right)), ny = Math.max(r.top, Math.min(c.cy, r.bottom));
    return Math.hypot(c.cx - nx, c.cy - ny) < c.r - tolerance;
  }
  return Math.min(a.right, b.right) - Math.max(a.left, b.left) > tolerance &&
    Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > tolerance;
}
// L/ZL/R/ZR have a tap area wider than the button you see (their quarter of the black margin).
// That extra area only fills free space: fitHitAreas trims it away from everything visible —
// other buttons, the other shoulder buttons and the bottom screen — keeping `gap` px clear, and
// never trims the visible button itself. Two widened areas that still meet are split halfway
// between their visible buttons. All rects are { left, top, right, bottom } in screen px.
//   wide: { key: { band, core } }  band = the full tap area, core = the visible button
//   obstacles: { key: rect }       visible parts of everything else
export const WIDE_KEYS = ['L', 'ZL', 'R', 'ZR'];
const rectArea = (r) => Math.max(0, r.right - r.left) * Math.max(0, r.bottom - r.top);
const meets = (a, b, tolerance = 0) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > tolerance &&
  Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > tolerance;
export function fitHitAreas(wide, obstacles = {}, gap = 4) {
  const out = {};
  for (const [key, { band, core }] of Object.entries(wide)) {
    let r = { left: band.left, top: band.top, right: band.right, bottom: band.bottom };
    const others = [
      ...Object.entries(obstacles).filter(([k]) => k !== key).map(([, v]) => v),
      ...Object.entries(wide).filter(([k]) => k !== key).map(([, v]) => v.core),
    ];
    for (const o of others) {
      if (!meets(r, o, 1) || meets(core, o, 1)) continue; // visible parts meeting are reported, not trimmed
      const options = [];
      if (o.bottom <= core.top + 1) options.push({ ...r, top: Math.max(r.top, Math.min(core.top, o.bottom + gap)) });
      if (o.top >= core.bottom - 1) options.push({ ...r, bottom: Math.min(r.bottom, Math.max(core.bottom, o.top - gap)) });
      if (o.right <= core.left + 1) options.push({ ...r, left: Math.max(r.left, Math.min(core.left, o.right + gap)) });
      if (o.left >= core.right - 1) options.push({ ...r, right: Math.min(r.right, Math.max(core.right, o.left - gap)) });
      if (options.length) r = options.reduce((best, c) => (rectArea(c) > rectArea(best) ? c : best));
    }
    out[key] = r;
  }
  const keys = Object.keys(out);
  for (let i = 0; i < keys.length; i++) {
    for (let j = i + 1; j < keys.length; j++) {
      const a = out[keys[i]], b = out[keys[j]];
      if (!meets(a, b)) continue;
      const ca = wide[keys[i]].core, cb = wide[keys[j]].core;
      if (ca.bottom <= cb.top) { const m = (ca.bottom + cb.top) / 2; a.bottom = Math.min(a.bottom, m); b.top = Math.max(b.top, m); }
      else if (cb.bottom <= ca.top) { const m = (cb.bottom + ca.top) / 2; b.bottom = Math.min(b.bottom, m); a.top = Math.max(a.top, m); }
      else if (ca.right <= cb.left) { const m = (ca.right + cb.left) / 2; a.right = Math.min(a.right, m); b.left = Math.max(b.left, m); }
      else if (cb.right <= ca.left) { const m = (cb.right + ca.left) / 2; b.right = Math.min(b.right, m); a.left = Math.max(a.left, m); }
    }
  }
  return out;
}

// How far a control's box must move to stay inside `bounds` ({ left, top, right, bottom }).
export function shiftInside(r, bounds) {
  let dx = 0, dy = 0;
  if (r.left < bounds.left) dx = bounds.left - r.left; else if (r.right > bounds.right) dx = bounds.right - r.right;
  if (r.top < bounds.top) dy = bounds.top - r.top; else if (r.bottom > bounds.bottom) dy = bounds.bottom - r.bottom;
  return { dx, dy };
}
// Controls reaching into the home-bar area (below `homeTop`), for a short, neutral note.
export function inHomeBar(shapes, homeTop) {
  return Object.keys(shapes).filter((k) => shapes[k].bottom > homeTop + 1);
}

// Returns [[keyA, keyB], ...] for every pair of shapes whose tap areas overlap.
export function findOverlaps(shapes) {
  const keys = Object.keys(shapes);
  const out = [];
  for (let i = 0; i < keys.length; i++) {
    for (let j = i + 1; j < keys.length; j++) {
      if (shapesOverlap(shapes[keys[i]], shapes[keys[j]])) out.push([keys[i], keys[j]]);
    }
  }
  return out;
}

export function loadLayout(storage = globalThis.localStorage) {
  try { return normalizeLayout(storage?.getItem(LAYOUT_KEY) || null); } catch { return normalizeLayout(null); }
}
export function saveLayout(layout, storage = globalThis.localStorage) {
  try {
    if (!isEmpty(layout)) storage.setItem(LAYOUT_KEY, JSON.stringify(normalizeLayout(layout)));
    else storage.removeItem(LAYOUT_KEY);
    return true;
  } catch { return false; }
}

// ---------------------------------------------------------------- page side
export function initLayoutEditor({ onEnter = () => {}, onExit = () => {}, onOptions = () => {} } = {}) {
  const $ = (id) => document.getElementById(id);
  const view = $('game-view');
  const ui = { panel: $('layout-editor'), name: $('le-name'), scale: $('le-scale'), scaleValue: $('le-scale-value'),
    warning: $('le-warning'), json: $('le-json'), status: $('le-status'), move: $('le-move'),
    x: $('le-x'), y: $('le-y'), hint: $('le-hint'), cstick: $('le-cstick'), combine: $('le-combine') };
  const deck = view.querySelector('.control-deck');
  let layout = loadLayout();
  const opts = () => optionsOf(layout);
  // With the D-pad and the left slide pad combined, the pad stands in the D-pad's place and uses
  // the D-pad's position and size: both are the item 'dpad'.
  const keyOf = (el) => (el.dataset.adjust === 'lstick' && opts().combine ? 'dpad' : el.dataset.adjust);
  const nameOf = (key) => (key === 'dpad' && opts().combine ? '十字キー／スライドパッド' : ITEM_NAMES[key]);
  // Only what is shown counts (a hidden C stick or the D-pad/pad not in use has no tap area).
  const elements = () => {
    const out = {};
    for (const el of view.querySelectorAll('[data-adjust]')) if (el.getClientRects().length) out[keyOf(el)] = el;
    return out;
  };
  let active = false;
  let selected = null;
  let drag = null;

  const size = () => ({ w: view.clientWidth || innerWidth, h: view.clientHeight || innerHeight });

  // The safe areas in px (env() cannot be read directly), measured with probes.
  const probes = {};
  function safe(name) {
    if (!probes[name]) {
      const el = document.createElement('div');
      el.setAttribute('aria-hidden', 'true');
      el.style.cssText = `position:fixed;left:0;top:0;width:0;visibility:hidden;pointer-events:none;height:var(--safe-${name}, 0px)`;
      document.body.append(el);
      probes[name] = el;
    }
    return probes[name].getBoundingClientRect().height || 0;
  }
  const extra = () => ({ safeTop: safe('top'), safeBottom: safe('bottom') });

  function showOptions() {
    const o = opts();
    if (!deck) return;
    deck.classList.toggle('cstick-off', !o.cstick);
    deck.classList.toggle('cstick-on', o.cstick);
    deck.classList.toggle('combined', o.combine);
    deck.classList.toggle('pad-stick', o.combine && o.pad === 'stick');
    deck.classList.toggle('pad-dpad', o.combine && o.pad !== 'stick');
    const toggle = $('pad-toggle');
    if (toggle) {
      const stick = o.pad === 'stick';
      toggle.querySelector('[data-pad="dpad"]')?.classList.toggle('on', !stick);
      toggle.querySelector('[data-pad="stick"]')?.classList.toggle('on', stick);
      toggle.setAttribute('aria-label', `十字キーとスライドパッドを切り替え（いま: ${stick ? 'スライドパッド' : '十字キー'}）`);
    }
  }

  function apply() {
    showOptions();
    const { w, h } = size();
    for (const el of view.querySelectorAll('[data-adjust]')) {
      const v = layout.items[keyOf(el)];
      el.style.translate = v && (v.x || v.y) ? `${(v.x * w).toFixed(1)}px ${(v.y * h).toFixed(1)}px` : '';
      el.style.scale = v && v.s !== 1 ? String(v.s) : '';
    }
    fitShoulders();
  }

  // The visible part of a control: the inner button of L/ZL/R/ZR, the element itself otherwise.
  const visiblePart = (key, el) => (WIDE_KEYS.includes(key) && el.firstElementChild) || el;
  const box = (el) => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; };
  function bottomScreen() {
    const canvas = box($('screen'));
    const w = canvas.right - canvas.left;
    return { left: canvas.left + w * 0.1, right: canvas.right - w * 0.1, top: (canvas.top + canvas.bottom) / 2, bottom: canvas.bottom };
  }
  // A・B・X・Y count as their four round buttons, not the box around the diamond.
  const faceParts = (el) => [...el.querySelectorAll('[data-button]')];
  // Shrinks the widened tap areas of L/ZL/R/ZR so they give way (fitHitAreas), via --hit-inset.
  function fitShoulders() {
    const els = elements();
    const wide = {}, obstacles = {};
    for (const [key, el] of Object.entries(els)) {
      if (!el.getClientRects().length) continue;
      if (WIDE_KEYS.includes(key)) wide[key] = { band: box(el), core: box(visiblePart(key, el)) };
      else if (key === 'face') faceParts(el).forEach((b, i) => { obstacles[`face.${i}`] = box(b); });
      else obstacles[key] = box(el);
    }
    if (!Object.keys(wide).length) return;
    obstacles.bottomScreen = bottomScreen();
    const fitted = fitHitAreas(wide, obstacles);
    for (const [key, r] of Object.entries(fitted)) {
      const el = els[key], b = wide[key].band;
      const s = layout.items[key]?.s || 1;
      const inset = [r.top - b.top, b.right - r.right, b.bottom - r.bottom, r.left - b.left].map((v) => Math.max(0, v / s));
      if (inset.every((v) => v < 0.5)) el.style.removeProperty('--hit-inset');
      else el.style.setProperty('--hit-inset', inset.map((v) => `${v.toFixed(1)}px`).join(' '));
    }
  }

  function shapes() {
    const out = {};
    for (const [key, el] of Object.entries(elements())) {
      const parts = key === 'face' ? faceParts(el).map((b, i) => [`face.${i}`, b]) : [[key, visiblePart(key, el)]];
      for (const [k, part] of parts) {
        const r = part.getBoundingClientRect();
        if (!r.width || !r.height) continue;
        out[k] = { left: r.left, top: r.top, right: r.right, bottom: r.bottom, round: getComputedStyle(part).borderRadius === '50%' };
      }
    }
    return out;
  }
  const owner = (k) => k.split('.')[0];

  function check() {
    const all = shapes();
    const seen = new Set();
    const pairs = findOverlaps(all).map(([a, b]) => [owner(a), owner(b)])
      .filter(([a, b]) => a !== b && !seen.has(`${a}|${b}`) && seen.add(`${a}|${b}`));
    const bottom = bottomScreen();
    const onScreen = [...new Set(Object.keys(all).filter((k) => !['back', 'menu'].includes(owner(k)) && shapesOverlap(all[k], bottom)).map(owner))];
    const bad = new Set([...pairs.flat(), ...onScreen]);
    for (const [key, el] of Object.entries(elements())) el.classList.toggle('adjust-overlap', bad.has(key));
    const lines = [];
    // Only what you can see counts here: the widened areas of L/ZL/R/ZR give way by themselves.
    if (pairs.length) lines.push(`ボタン同士が重なっています: ${pairs.map(([a, b]) => `${nameOf(a)}と${nameOf(b)}`).join('、')}`);
    if (onScreen.length) lines.push(`下画面と重なっています: ${onScreen.map((k) => nameOf(k)).join('、')}`);
    ui.warning.textContent = lines.join('\n');
    ui.warning.hidden = !lines.length;
    // Not a warning: iOS's home gesture starts at the bottom edge and a page cannot turn it off.
    const vh = window.visualViewport?.height || innerHeight;
    const low = [...new Set(inHomeBar(all, vh - safe('bottom')).map(owner))];
    ui.hint.hidden = !low.length;
  }

  function renderPanel() {
    const v = selected ? layout.items[selected] || { x: 0, y: 0, s: 1 } : null;
    ui.name.textContent = selected ? `選択中: ${nameOf(selected)}` : 'ボタンを指でドラッグして動かします';
    const o = opts();
    ui.cstick.checked = o.cstick;
    ui.combine.checked = o.combine;
    ui.scale.disabled = !selected;
    ui.scale.value = v ? v.s : 1;
    ui.scaleValue.textContent = v ? `${Math.round(v.s * 100)}%` : '';
    const { w, h } = size();
    for (const [axis, input, total] of [['x', ui.x, w], ['y', ui.y, h]]) {
      input.disabled = !selected;
      for (const b of document.querySelectorAll(`[data-nudge^="${axis}"]`)) b.disabled = !selected;
      if (document.activeElement !== input) input.value = v ? String(Math.round(v[axis] * total)) : '';
    }
    ui.json.value = serializeLayout(layout, size(), extra());
    for (const [key, el] of Object.entries(elements())) el.classList.toggle('adjust-selected', key === selected);
  }

  function commit() {
    layout = normalizeLayout(layout);
    const ok = saveLayout(layout);
    ui.status.textContent = ok ? '' : 'この端末に保存できませんでした（プライベートブラウズなど）。値をコピーして共有はできます。';
    apply();
    check();
    renderPanel();
  }

  function setItem(key, patch) {
    const v = { x: 0, y: 0, s: 1, ...(layout.items[key] || {}), ...patch };
    layout.items[key] = v;
  }

  // Keeps a moved control on screen: below the notch's safe area, inside the window's width, and
  // down to the window's bottom edge — the home-bar area may be used if the player moves a control
  // there (the default layout stays above it; a short note explains the home gesture).
  function keepInside(key, el) {
    // The box around everything visible (the round A・B・X・Y reach a little past their grid).
    const r = [el, ...(key === 'face' ? faceParts(el) : [])].map(box).reduce((u, b) => ({
      left: Math.min(u.left, b.left), top: Math.min(u.top, b.top), right: Math.max(u.right, b.right), bottom: Math.max(u.bottom, b.bottom),
    }));
    const { w, h } = size();
    const vw = innerWidth, vh = window.visualViewport?.height || innerHeight;
    const { dx, dy } = shiftInside(r, { left: 0, top: safe('top'), right: vw, bottom: vh });
    if (dx || dy) {
      const v = layout.items[key];
      setItem(key, { x: v.x + dx / w, y: v.y + dy / h });
      apply();
    }
  }

  // While adjusting, every pointer event on the play screen is taken here (capture phase) and never
  // reaches the touch pad, the screen or the toolbar, so nothing is sent to the game.
  const inView = (t) => t instanceof Element && view.contains(t);
  document.addEventListener('pointerdown', (e) => {
    if (!active || !inView(e.target)) return;
    e.preventDefault();
    e.stopPropagation();
    const el = e.target.closest('[data-adjust]');
    if (!el || drag) return;
    selected = keyOf(el);
    const v = layout.items[selected] || { x: 0, y: 0, s: 1 };
    drag = { key: selected, el, id: e.pointerId, x: e.clientX, y: e.clientY, ox: v.x, oy: v.y, moved: false };
    try { el.setPointerCapture(e.pointerId); } catch { /* synthetic events */ }
    el.classList.add('adjust-dragging');
    renderPanel();
  }, { capture: true });
  document.addEventListener('pointermove', (e) => {
    if (!active) return;
    if (inView(e.target) || drag) { e.stopPropagation(); }
    if (!drag || e.pointerId !== drag.id) return;
    e.preventDefault();
    const { w, h } = size();
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (Math.hypot(dx, dy) > 2) drag.moved = true;
    setItem(drag.key, { x: drag.ox + dx / w, y: drag.oy + dy / h });
    apply();
  }, { capture: true });
  const endDrag = (e) => {
    if (!active) return;
    if (inView(e.target) || drag) e.stopPropagation();
    if (!drag || e.pointerId !== drag.id) return;
    drag.el.classList.remove('adjust-dragging');
    keepInside(drag.key, drag.el);
    drag = null;
    commit();
  };
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) document.addEventListener(type, endDrag, { capture: true });
  for (const type of ['click', 'dblclick', 'contextmenu']) {
    document.addEventListener(type, (e) => {
      if (active && inView(e.target)) { e.preventDefault(); e.stopPropagation(); }
    }, { capture: true });
  }

  ui.scale.addEventListener('input', () => {
    if (!selected) return;
    setItem(selected, { s: Number(ui.scale.value) });
    apply();
    ui.scaleValue.textContent = `${Math.round(Number(ui.scale.value) * 100)}%`;
  });
  ui.scale.addEventListener('change', () => { if (selected) { keepInside(selected, elements()[selected]); commit(); } });

  // Position in px: typed numbers and 1 px −/＋ steps. Stored relative like a drag, and kept on
  // screen, overlap-checked and shoulder areas refitted the same way (keepInside, commit).
  function moveTo(axis, px) {
    if (!selected || !Number.isFinite(px)) return;
    const { w, h } = size();
    setItem(selected, { [axis]: px / (axis === 'x' ? w : h) });
    apply();
    keepInside(selected, elements()[selected]);
    commit();
  }
  const current = (axis) => {
    const v = layout.items[selected] || { x: 0, y: 0 };
    const { w, h } = size();
    return Math.round(v[axis] * (axis === 'x' ? w : h));
  };
  for (const [axis, input] of [['x', ui.x], ['y', ui.y]]) {
    input.addEventListener('change', () => {
      const px = Number(String(input.value).replace('−', '-').trim());
      if (Number.isFinite(px)) moveTo(axis, Math.round(px));
      input.blur();
      renderPanel();
    });
  }
  for (const b of document.querySelectorAll('[data-nudge]')) {
    b.addEventListener('click', () => {
      const [axis, step] = [b.dataset.nudge[0], Number(b.dataset.nudge.slice(1))];
      if (selected) moveTo(axis, current(axis) + step);
    });
  }

  // Show the right slide pad / combine the D-pad and the left slide pad. A control that is no
  // longer shown is deselected; the page releases every held input (onOptions).
  function setOptions(patch) {
    const o = { ...opts(), ...patch };
    layout.options = o;
    onOptions(o);
    apply();
    if (selected && !elements()[selected]) selected = null;
    commit();
  }
  ui.cstick.addEventListener('change', () => setOptions({ cstick: ui.cstick.checked }));
  ui.combine.addEventListener('change', () => setOptions({ combine: ui.combine.checked }));

  $('le-done').onclick = () => exit();
  $('le-reset').onclick = () => {
    if (!confirm('ボタン配置を既定の配置に戻しますか？')) return;
    layout = normalizeLayout(null);
    selected = null;
    commit();
    ui.status.textContent = '既定の配置に戻しました。';
  };
  $('le-copy').onclick = async () => {
    const text = serializeLayout(layout, size(), extra());
    ui.json.value = text;
    let copied = false;
    try { await navigator.clipboard.writeText(text); copied = true; } catch { /* fall back below */ }
    if (!copied) {
      ui.json.focus();
      ui.json.select();
      ui.json.setSelectionRange(0, text.length);
      try { copied = document.execCommand('copy'); } catch { copied = false; }
    }
    ui.status.textContent = copied ? '値をコピーしました。' : 'コピーできませんでした。下の値を長押しして選択し、コピーしてください。';
  };
  ui.move.onclick = () => {
    const bottom = ui.panel.classList.toggle('at-bottom');
    ui.move.textContent = bottom ? 'パネルを上へ' : 'パネルを下へ';
  };

  function enter() {
    if (active) return;
    active = true;
    selected = null;
    document.body.classList.add('adjusting');
    ui.panel.hidden = false;
    ui.status.textContent = '';
    onEnter();
    apply();
    check();
    renderPanel();
  }
  function exit() {
    if (!active) return;
    drag = null;
    selected = null;
    commit();
    active = false;
    document.body.classList.remove('adjusting');
    ui.panel.hidden = true;
    for (const el of Object.values(elements())) el.classList.remove('adjust-overlap', 'adjust-selected', 'adjust-dragging');
    onExit();
  }

  apply();
  // The 十字 ⇄ パッド button while playing: switches what the D-pad's place shows and remembers it.
  // The caller releases the D-pad and the stick first, so nothing stays pressed.
  function togglePad() {
    const o = opts();
    if (!o.combine) return o.pad;
    layout.options = { ...o, pad: o.pad === 'stick' ? 'dpad' : 'stick' };
    layout = normalizeLayout(layout);
    saveLayout(layout);
    apply();
    return opts().pad;
  }

  return { enter, exit, apply, togglePad, get options() { return opts(); }, get active() { return active; }, get layout() { return layout; } };
}
