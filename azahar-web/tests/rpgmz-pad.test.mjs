// Virtual buttons for PC games (web/gaemboy3ds-rpgmz-pad.js): layout storage separate from the 3DS
// layout, default places outside the game picture, D-pad directions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BUTTON_IDS, BUTTONS, dpadKeys, loadPcLayout, normalizePcLayout, PC_LAYOUT_KEY, placeOf, savePcLayout,
} from '../web/gaemboy3ds-rpgmz-pad.js';
import { LAYOUT_KEY, loadLayout } from '../web/gaemboy3ds-layout.js';

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return { map, getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)), removeItem: (k) => map.delete(k) };
}

// MZ fits its 816x624 picture into the screen, centred.
function gameRect(w, h) {
  const scale = Math.min(w / 816, h / 624);
  const gw = 816 * scale, gh = 624 * scale;
  return { left: (w - gw) / 2, top: (h - gh) / 2, right: (w + gw) / 2, bottom: (h + gh) / 2 };
}
const overlaps = (a, b) => a.left < b.right && b.left < a.left + a.width && a.top < b.bottom && b.top < a.top + a.height;
const overlap2 = (a, b) => a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height;

test('the minimum buttons hold MZ Input keys', () => {
  const keys = BUTTONS.flatMap((b) => b.keys).sort();
  assert.deepEqual(keys, ['down', 'escape', 'left', 'ok', 'pagedown', 'pageup', 'right', 'shift', 'up'].sort());
});

test('default places stay off the game picture and apart from each other (iPhone 16 portrait and landscape)', () => {
  const layout = normalizePcLayout(null);
  for (const [w, h] of [[852, 393], [393, 852]]) {
    const game = gameRect(w, h);
    const rects = BUTTON_IDS.map((id) => [id, placeOf(layout, id, w, h)]);
    for (const [id, r] of rects) {
      assert.ok(!overlaps(r, game), `${id} on the game at ${w}x${h}`);
      assert.ok(r.left >= 0 && r.top >= 0 && r.left + r.width <= w && r.top + r.height <= h, `${id} on screen`);
    }
    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        assert.ok(!overlap2(rects[i][1], rects[j][1]), `${rects[i][0]} / ${rects[j][0]} at ${w}x${h}`);
      }
    }
    // The ≡ menu button (top left, 6..42 px) stays free.
    for (const [id, r] of rects) assert.ok(!overlap2(r, { left: 0, top: 0, width: 48, height: 48 }), `${id} under ≡`);
  }
});

test('moved and resized buttons are stored per orientation and stay on screen', () => {
  const layout = normalizePcLayout({ landscape: { ok: { x: -0.1, y: 0, s: 1.5 } } });
  const moved = placeOf(layout, 'ok', 852, 393);
  const base = placeOf(normalizePcLayout(null), 'ok', 852, 393);
  assert.ok(Math.abs(moved.width - base.width * 1.5) < 0.01);
  assert.ok(moved.left < base.left - 60);
  assert.deepEqual(placeOf(layout, 'ok', 393, 852), placeOf(normalizePcLayout(null), 'ok', 393, 852), 'portrait unchanged');
  const far = placeOf(normalizePcLayout({ portrait: { dpad: { x: -1, y: 1, s: 1.6 } } }), 'dpad', 393, 852);
  assert.ok(far.left >= 0 && far.top + far.height <= 852);
  assert.deepEqual(normalizePcLayout({ landscape: { ok: { x: 5, y: 'a', s: 9 }, nope: { x: 1 } }, visible: 'yes' }),
    { version: 1, landscape: { ok: { x: 1, y: 0, s: 1.6 } } });
});

test('PC layout uses its own key; the 3DS layout key and value are never touched', () => {
  const layout3ds = JSON.stringify({ version: 1, items: { dpad: { x: 0.1, y: -0.05, s: 1.2 } } });
  const storage = memoryStorage({ [LAYOUT_KEY]: layout3ds, 'gb3ds-home-platform': 'pc' });
  const before3ds = loadLayout(storage);
  assert.equal(loadPcLayout(storage).landscape, undefined, 'the 3DS layout is not read as the PC one');
  assert.ok(savePcLayout({ landscape: { ok: { x: 0.02, y: 0, s: 1 } }, visible: false }, true, storage));
  assert.deepEqual(JSON.parse(storage.getItem(PC_LAYOUT_KEY)), { version: 1, visible: false, landscape: { ok: { x: 0.02, y: 0, s: 1 } } });
  assert.equal(storage.getItem(LAYOUT_KEY), layout3ds, '3DS value byte for byte');
  assert.deepEqual(loadLayout(storage), before3ds);
  assert.deepEqual(loadPcLayout(storage).landscape, { ok: { x: 0.02, y: 0, s: 1 } });
  // Back to defaults (and visibility equal to the device default): the PC key is removed.
  savePcLayout({ visible: true }, true, storage);
  assert.equal(storage.getItem(PC_LAYOUT_KEY), null);
  assert.equal(storage.getItem(LAYOUT_KEY), layout3ds);
  assert.deepEqual([...storage.map.keys()].sort(), ['gb3ds-home-platform', LAYOUT_KEY].sort());
});

test('one PC layout for every PC game: nothing in it depends on the game', () => {
  const storage = memoryStorage();
  savePcLayout({ portrait: { dash: { x: 0, y: -0.05, s: 1 } } }, true, storage);
  assert.deepEqual([...storage.map.keys()], [PC_LAYOUT_KEY]);
  assert.doesNotMatch(storage.getItem(PC_LAYOUT_KEY), /[0-9a-f]{16}|gameId/);
});

test('D-pad: dead centre, four directions and diagonals', () => {
  assert.deepEqual(dpadKeys(0, 0, 60), []);
  assert.deepEqual(dpadKeys(5, 5, 60), []);
  assert.deepEqual(dpadKeys(50, 0, 60), ['right']);
  assert.deepEqual(dpadKeys(-50, 3, 60), ['left']);
  assert.deepEqual(dpadKeys(0, -50, 60), ['up']);
  assert.deepEqual(dpadKeys(0, 50, 60), ['down']);
  assert.deepEqual(dpadKeys(40, 40, 60).sort(), ['down', 'right']);
  assert.deepEqual(dpadKeys(-40, -40, 60).sort(), ['left', 'up']);
});
