import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ITEMS, LAYOUT_KEY, SCALE_MAX, SCALE_MIN, TOP_GAP_MAX, findOverlaps, loadLayout, normalizeLayout, saveLayout, serializeLayout, shapesOverlap,
} from '../web/gaemboy3ds-layout.js';

const memory = () => {
  const data = new Map();
  return { getItem: (k) => (data.has(k) ? data.get(k) : null), setItem: (k, v) => data.set(k, String(v)), removeItem: (k) => data.delete(k), data };
};

test('every play-screen control can be adjusted', () => {
  assert.deepEqual(ITEMS.map(([k]) => k).sort(),
    ['A', 'B', 'L', 'R', 'X', 'Y', 'ZL', 'ZR', 'back', 'cstick', 'dpad', 'lstick', 'menu', 'select', 'start'].sort());
});

test('layouts are cleaned: unknown keys dropped, values limited, defaults omitted', () => {
  const out = normalizeLayout({ items: {
    A: { x: 0.12345678, y: -2, s: 9 }, B: { x: 0, y: 0, s: 1 }, nope: { x: 1 }, X: { x: 'a', y: null, s: 0.1 },
  } });
  assert.deepEqual(out, { version: 1, items: { A: { x: 0.1235, y: -1, s: SCALE_MAX }, X: { x: 0, y: 0, s: SCALE_MIN } } });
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
  assert.deepEqual(parsed.items.A, { x: 0, y: 0, s: 1 });
  assert.deepEqual(normalizeLayout(text), layout);
});

test('only the layout key is written, and an empty layout removes it', () => {
  const storage = memory();
  storage.setItem('gb3ds-cloud-last', 'keep');
  assert.ok(saveLayout(normalizeLayout({ items: { B: { x: 0.1, y: 0, s: 1 } } }), storage));
  assert.deepEqual(loadLayout(storage).items, { B: { x: 0.1, y: 0, s: 1 } });
  assert.ok(saveLayout(normalizeLayout(null), storage));
  assert.equal(storage.getItem(LAYOUT_KEY), null);
  assert.deepEqual([...storage.data.keys()], ['gb3ds-cloud-last']);
  const broken = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); }, removeItem() {} };
  assert.deepEqual(loadLayout(broken), { version: 1, items: {} });
  assert.equal(saveLayout(normalizeLayout({ items: { B: { x: 0.1 } } }), broken), false);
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

test('the top gap is kept in px, never negative (the safe area stays clear), saved and reset', () => {
  assert.equal(normalizeLayout({ topGap: -30, items: {} }).topGap, 0);
  assert.equal(normalizeLayout({ topGap: 9999, items: {} }).topGap, TOP_GAP_MAX);
  assert.equal(normalizeLayout({ topGap: 12.6, items: {} }).topGap, 13);
  assert.equal('topGap' in normalizeLayout({ topGap: null, items: {} }), false);
  assert.equal('topGap' in normalizeLayout({ topGap: 'x', items: {} }), false);
  const store = memory();
  assert.ok(saveLayout(normalizeLayout({ topGap: 24, items: {} }), store));
  assert.equal(loadLayout(store).topGap, 24);
  assert.ok(saveLayout(normalizeLayout({ topGap: 0, items: {} }), store));
  assert.equal(loadLayout(store).topGap, 0);
  assert.ok(saveLayout(normalizeLayout(null), store));
  assert.equal(store.data.has(LAYOUT_KEY), false);
  const shared = JSON.parse(serializeLayout(normalizeLayout(null), { w: 1, h: 1 }, { topGap: 0, safeTop: 59 }));
  assert.equal(shared.topGap, 0);
  assert.equal(shared.safeTop, 59);
  assert.equal(normalizeLayout(shared).topGap, 0);
});
