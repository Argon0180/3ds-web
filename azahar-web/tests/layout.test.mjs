import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ITEMS, LAYOUT_KEY, SCALE_MAX, SCALE_MIN, FACE_KEYS, WIDE_KEYS, DEFAULT_OPTIONS, normalizeOptions, optionsOf, inHomeBar, shiftInside, fitHitAreas, findOverlaps, loadLayout, normalizeLayout, saveLayout, serializeLayout, shapesOverlap,
} from '../web/gaemboy3ds-layout.js';

const memory = () => {
  const data = new Map();
  return { getItem: (k) => (data.has(k) ? data.get(k) : null), setItem: (k, v) => data.set(k, String(v)), removeItem: (k) => data.delete(k), data };
};

test('every play-screen control can be adjusted, A・B・X・Y as one group', () => {
  assert.deepEqual(ITEMS.map(([k]) => k).sort(),
    ['L', 'R', 'ZL', 'ZR', 'back', 'cstick', 'dpad', 'face', 'lstick', 'menu', 'padToggle', 'select', 'start'].sort());
  assert.deepEqual(FACE_KEYS, ['A', 'B', 'X', 'Y']);
});

test('layouts are cleaned: unknown keys dropped, values limited, defaults omitted', () => {
  const out = normalizeLayout({ items: {
    dpad: { x: 0.12345678, y: -2, s: 9 }, select: { x: 0, y: 0, s: 1 }, nope: { x: 1 }, start: { x: 'a', y: null, s: 0.1 },
  } });
  assert.deepEqual(out, { version: 1, items: { dpad: { x: 0.1235, y: -1, s: SCALE_MAX }, start: { x: 0, y: 0, s: SCALE_MIN } } });
  assert.deepEqual(normalizeLayout('not json'), { version: 1, items: {} });
  assert.deepEqual(normalizeLayout(null), { version: 1, items: {} });
});

test('the shared JSON lists every control and reads back to the same layout', () => {
  const layout = normalizeLayout({ items: { L: { x: 0.01, y: -0.2, s: 1.2 } } });
  const text = serializeLayout(layout, { w: 393, h: 852 });
  const parsed = JSON.parse(text);
  assert.equal(parsed.version, 1);
  assert.equal(parsed.basis, 'game-view');
  assert.deepEqual(parsed.viewport, { w: 393, h: 852 });
  assert.equal(Object.keys(parsed.items).length, ITEMS.length);
  assert.deepEqual(parsed.items.L, { x: 0.01, y: -0.2, s: 1.2 });
  assert.deepEqual(parsed.items.face, { x: 0, y: 0, s: 1 });
  assert.equal('A' in parsed.items, false);
  assert.deepEqual(normalizeLayout(text), layout);
});

test('only the layout key is written, and an empty layout removes it', () => {
  const storage = memory();
  storage.setItem('gb3ds-cloud-last', 'keep');
  assert.ok(saveLayout(normalizeLayout({ items: { dpad: { x: 0.1, y: 0, s: 1 } } }), storage));
  assert.deepEqual(loadLayout(storage).items, { dpad: { x: 0.1, y: 0, s: 1 } });
  assert.ok(saveLayout(normalizeLayout(null), storage));
  assert.equal(storage.getItem(LAYOUT_KEY), null);
  assert.deepEqual([...storage.data.keys()], ['gb3ds-cloud-last']);
  const broken = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); }, removeItem() {} };
  assert.deepEqual(loadLayout(broken), { version: 1, items: {} });
  assert.equal(saveLayout(normalizeLayout({ items: { dpad: { x: 0.1 } } }), broken), false);
});

test('overlap uses circles for round buttons, so the default ABXY diamond does not overlap', () => {
  const k = 44, d = k * 1.14, c = (cx, cy) => ({ left: cx - d / 2, right: cx + d / 2, top: cy - d / 2, bottom: cy + d / 2, round: true });
  const face = { X: c(1.5 * k, 0.5 * k), Y: c(0.5 * k, 1.5 * k), A: c(2.5 * k, 1.5 * k), B: c(1.5 * k, 2.5 * k) };
  assert.deepEqual(findOverlaps(face), []);
  assert.deepEqual(findOverlaps({ ...face, Y: c(1.2 * k, 0.9 * k) }), [['X', 'Y']]);
  const rect = (l, t, r, b) => ({ left: l, top: t, right: r, bottom: b, round: false });
  assert.equal(shapesOverlap(rect(0, 0, 38, 113), rect(0, 113, 38, 226)), false, 'L and ZL only touch');
  assert.equal(shapesOverlap(rect(0, 0, 38, 113), rect(0, 100, 38, 226)), true);
  assert.equal(shapesOverlap(c(100, 100), rect(0, 0, 60, 60)), false);
  assert.equal(shapesOverlap(c(70, 70), rect(0, 0, 60, 60)), true);
});

test('the old top gap is ignored (fixed at 12 px now) and not written again', () => {
  const store = memory();
  store.setItem(LAYOUT_KEY, JSON.stringify({ version: 1, topGap: 60, items: { dpad: { x: 0, y: 0.1, s: 1 } } }));
  const loaded = loadLayout(store);
  assert.deepEqual(loaded, { version: 1, items: { dpad: { x: 0, y: 0.1, s: 1 } } });
  assert.deepEqual(normalizeLayout({ topGap: 60, items: {} }), { version: 1, items: {} });
  const shared = JSON.parse(serializeLayout(loaded, { w: 1, h: 1 }, { safeTop: 59, safeBottom: 34 }));
  assert.equal('topGap' in shared, false);
  assert.equal(shared.safeTop, 59);
  assert.equal(shared.safeBottom, 34);
  assert.deepEqual(normalizeLayout(shared), loaded);
});

test('older separate A/B/X/Y offsets become the group offset (their average)', () => {
  // The whole diamond moved together: the group lands exactly there.
  const all = Object.fromEntries(FACE_KEYS.map((k) => [k, { x: 0.1, y: -0.05, s: 1.2 }]));
  assert.deepEqual(normalizeLayout({ items: all }).items, { face: { x: 0.1, y: -0.05, s: 1.2 } });
  // Only A moved: a quarter of it, the others count as not moved.
  assert.deepEqual(normalizeLayout({ items: { A: { x: 0.2, y: 0, s: 1 } } }).items, { face: { x: 0.05, y: 0, s: 1 } });
  // A group value wins over leftovers.
  assert.deepEqual(normalizeLayout({ items: { face: { x: 0, y: 0.1, s: 1 }, A: { x: 0.5, y: 0, s: 1 } } }).items,
    { face: { x: 0, y: 0.1, s: 1 } });
  const store = memory();
  store.setItem(LAYOUT_KEY, JSON.stringify({ version: 1, items: all }));
  assert.ok(saveLayout(loadLayout(store), store));
  assert.deepEqual(JSON.parse(store.getItem(LAYOUT_KEY)).items, { face: { x: 0.1, y: -0.05, s: 1.2 } });
});

// L sits in a 20×100 band (its quarter of the black margin) with a 20×40 visible button at the bottom.
const R = (left, top, right, bottom) => ({ left, top, right, bottom });
const lBand = { band: R(0, 0, 20, 100), core: R(0, 60, 20, 100) };

test('the widened tap area of L/ZL/R/ZR keeps its full size when nothing is near', () => {
  assert.deepEqual(WIDE_KEYS, ['L', 'ZL', 'R', 'ZR']);
  const out = fitHitAreas({ L: lBand }, { A: R(100, 0, 140, 40), bottomScreen: R(20, 0, 200, 100) });
  assert.deepEqual(out.L, R(0, 0, 20, 100)); // touching the bottom screen edge is not a meeting
});

test('the widened area gives way to a button moved into it, keeping the visible button whole', () => {
  // Y moved over the empty upper part of the band.
  const out = fitHitAreas({ L: lBand }, { Y: R(5, 10, 45, 40) });
  assert.deepEqual(out.L, R(0, 44, 20, 100)); // trimmed below Y with a 4 px gap
  assert.equal(shapesOverlap(out.L, R(5, 10, 45, 40)), false);
  // Coming from the right: the side that keeps the most area is trimmed.
  const side = fitHitAreas({ L: { band: R(0, 0, 40, 100), core: R(0, 60, 20, 100) } }, { X: R(30, 0, 60, 100) });
  assert.deepEqual(side.L, R(0, 0, 26, 100));
  // Pressed exactly where Y is, Y wins: the point is outside the trimmed L area.
  const p = { x: 20, y: 25 };
  assert.ok(!(p.x >= out.L.left && p.x <= out.L.right && p.y >= out.L.top && p.y <= out.L.bottom));
});

test('visible buttons meeting each other are left as they are (that is the only warning)', () => {
  const out = fitHitAreas({ L: lBand }, { B: R(10, 70, 50, 110) });
  assert.deepEqual(out.L, R(0, 0, 20, 100));
  assert.deepEqual(findOverlaps({ L: { ...lBand.core }, B: R(10, 70, 50, 110) }), [['L', 'B']]);
});

test('two widened areas share the space between their visible buttons', () => {
  // ZL moved up into L's band: L's area stops above ZL's button, ZL's stops below L's.
  const out = fitHitAreas({
    L: { band: R(0, 0, 20, 100), core: R(0, 60, 20, 100) },
    ZL: { band: R(0, 30, 20, 130), core: R(0, 30, 20, 50) },
  });
  assert.equal(shapesOverlap(out.L, out.ZL, 0), false);
  assert.ok(out.L.top <= 60 && out.L.bottom >= 100);
  assert.ok(out.ZL.top <= 30 && out.ZL.bottom >= 50);
});

test('the widened area never reaches over the bottom screen', () => {
  // L made larger: its band now reaches into the bottom screen.
  const out = fitHitAreas({ L: { band: R(-5, 0, 35, 100), core: R(-5, 60, 15, 100) } }, { bottomScreen: R(20, 0, 200, 100) });
  assert.ok(out.L.right <= 20);
});

test('a control may go down to the window bottom (home-bar area included), not past it', () => {
  // 393×852 with a 59 px notch area: bounds are the window below the notch.
  const bounds = { left: 0, top: 59, right: 393, bottom: 852 };
  assert.deepEqual(shiftInside(R(10, 790, 144, 845), bounds), { dx: 0, dy: 0 }); // inside the home bar: allowed
  assert.deepEqual(shiftInside(R(10, 800, 144, 900), bounds), { dx: 0, dy: -48 }); // past the edge: back to 852
  assert.deepEqual(shiftInside(R(-5, 40, 30, 80), bounds), { dx: 5, dy: 19 }); // never into the notch area
  // Only controls reaching below the top of the home bar (852 − 34) get the note.
  const shapes = { dpad: R(10, 682, 144, 816), face: R(248, 700, 383, 834), lstick: R(30, 580, 123, 818.4) };
  assert.deepEqual(inHomeBar(shapes, 818), ['face']);
});

test('the play screen gives the screens the spare px and keeps their 5:6 ratio', async () => {
  const { readFile } = await import('node:fs/promises');
  const css = await readFile(new URL('../web/gaemboy3ds-ui.css', import.meta.url), 'utf8');
  assert.match(css, /#game-view \{ height: 100%; display: flex; flex-direction: column; gap: 4px; \}/);
  assert.match(css, /margin-left: calc\(var\(--safe-left\) - max\(8px, var\(--safe-left\)\)\)/);
  assert.match(css, /width: min\(100cqw, calc\(100cqh \* 5 \/ 6\)\); aspect-ratio: 5 \/ 6;/);
  assert.match(css, /--play-top: calc\(var\(--safe-top\) \+ 12px\)/);
});

test('options: right slide pad shown and D-pad / pad separate by default; old data gets the defaults', () => {
  assert.deepEqual({ ...DEFAULT_OPTIONS }, { cstick: true, combine: false, pad: 'dpad' });
  assert.deepEqual(optionsOf(normalizeLayout({ items: { dpad: { x: 0, y: 0.1, s: 1 } } })), DEFAULT_OPTIONS);
  assert.deepEqual(normalizeOptions({ cstick: 'no', combine: 1, pad: 'up' }), DEFAULT_OPTIONS);
  // Defaults are not stored, so existing saves stay exactly as they were.
  assert.deepEqual(normalizeLayout({ options: { cstick: true, combine: false, pad: 'dpad' }, items: {} }), { version: 1, items: {} });
});

test('options are saved in the same key, listed in the copied JSON and cleared by a reset', () => {
  const store = memory();
  const layout = normalizeLayout({ options: { cstick: false, combine: true, pad: 'stick' }, items: {} });
  assert.deepEqual(layout.options, { cstick: false, combine: true, pad: 'stick' });
  assert.ok(saveLayout(layout, store));
  assert.deepEqual(optionsOf(loadLayout(store)), { cstick: false, combine: true, pad: 'stick' });
  // Only the remembered choice differs: just that is stored.
  assert.ok(saveLayout(normalizeLayout({ options: { pad: 'stick' }, items: {} }), store));
  assert.deepEqual(JSON.parse(store.getItem(LAYOUT_KEY)), { version: 1, items: {}, options: { pad: 'stick' } });
  const shared = JSON.parse(serializeLayout(normalizeLayout(null), { w: 1, h: 1 }));
  assert.deepEqual(shared.options, { cstick: true, combine: false, pad: 'dpad' });
  assert.deepEqual(JSON.parse(serializeLayout(layout, { w: 1, h: 1 })).options, layout.options);
  assert.equal(shared.items.padToggle.s, 1);
  // 元に戻す: the default layout, options included, removes the key.
  assert.ok(saveLayout(normalizeLayout(null), store));
  assert.equal(store.getItem(LAYOUT_KEY), null);
});
