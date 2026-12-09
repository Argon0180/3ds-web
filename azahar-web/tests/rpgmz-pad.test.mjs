// Virtual buttons for PC games (web/gaemboy3ds-rpgmz-pad.js): layout storage separate from the 3DS
// layout, default places outside the game picture, D-pad directions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addButton, buttonsOf, DEFAULT_BUTTONS, DPAD, dpadKeys, heldNames, inputChoices, KEYBOARD_KEYS, loadPcLayout, MAX_BUTTONS,
  normalizePcLayout, PC_LAYOUT_KEY, placeOf, removeButton, resetLayout, savePcLayout, updateButton,
} from '../web/gaemboy3ds-rpgmz-pad.js';

const BUTTON_IDS = [DPAD.id, ...DEFAULT_BUTTONS.map((b) => b.id)];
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

test('the default buttons hold MZ Input keys', () => {
  const keys = [...DPAD.keys, ...DEFAULT_BUTTONS.map((b) => b.key.input)].sort();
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
    { version: 2, landscape: { ok: { x: 1, y: 0, s: 1.6 } } });
});

test('PC layout uses its own key; the 3DS layout key and value are never touched', () => {
  const layout3ds = JSON.stringify({ version: 1, items: { dpad: { x: 0.1, y: -0.05, s: 1.2 } } });
  const storage = memoryStorage({ [LAYOUT_KEY]: layout3ds, 'gb3ds-home-platform': 'pc' });
  const before3ds = loadLayout(storage);
  assert.equal(loadPcLayout(storage).landscape, undefined, 'the 3DS layout is not read as the PC one');
  assert.ok(savePcLayout({ landscape: { ok: { x: 0.02, y: 0, s: 1 } }, visible: false }, true, storage));
  assert.deepEqual(JSON.parse(storage.getItem(PC_LAYOUT_KEY)), { version: 2, visible: false, landscape: { ok: { x: 0.02, y: 0, s: 1 } } });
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

test('buttons can be added and removed freely; places follow them', () => {
  let layout = normalizePcLayout(null);
  const r = addButton(layout, { key: { input: 'menu' } });
  layout = r.layout;
  assert.equal(r.id, 'b6');
  assert.deepEqual(buttonsOf(layout).at(-1), { id: 'b6', label: 'メニュー', key: { input: 'menu' } });
  assert.equal(buttonsOf(layout).length, 6);
  const p = placeOf(layout, 'b6', 852, 393);
  assert.ok(p.width > 0 && p.left >= 0 && p.left + p.width <= 852, 'added button on screen');
  // Removing defaults is allowed too, down to none (the D-pad stays a separate part).
  for (const id of ['ok', 'cancel', 'dash', 'pageup', 'pagedown']) layout = removeButton(layout, id);
  assert.deepEqual(buttonsOf(layout).map((b) => b.id), ['b6']);
  layout = removeButton(layout, 'b6');
  assert.deepEqual(layout.buttons, [], 'no buttons is stored as an empty list, not the defaults');
  assert.ok(!('b6' in (layout.landscape || {})), 'places of removed buttons are dropped');
  // Many buttons, up to the limit; ids stay unique.
  for (let i = 0; i < MAX_BUTTONS + 3; i++) layout = addButton(layout).layout;
  const ids = buttonsOf(layout).map((b) => b.id);
  assert.equal(ids.length, MAX_BUTTONS);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(!ids.includes('dpad'));
});

test('label and key of each button can be changed: MZ Input names or keyboard keys', () => {
  let layout = normalizePcLayout(null);
  layout = updateButton(layout, 'dash', { key: { input: 'control' } });
  assert.deepEqual(buttonsOf(layout).find((b) => b.id === 'dash'), { id: 'dash', label: 'Ctrl', key: { input: 'control' } }, 'default label follows the key');
  layout = updateButton(layout, 'dash', { label: '  スキップ  ' });
  assert.equal(buttonsOf(layout).find((b) => b.id === 'dash').label, 'スキップ');
  layout = updateButton(layout, 'dash', { key: { input: 'tab' } });
  assert.equal(buttonsOf(layout).find((b) => b.id === 'dash').label, 'スキップ', 'own label kept');
  const keyA = KEYBOARD_KEYS.find((k) => k.code === 'KeyA');
  layout = updateButton(layout, 'ok', { key: keyA });
  assert.deepEqual(buttonsOf(layout).find((b) => b.id === 'ok').key, { code: 'KeyA', key: 'a', keyCode: 65 });
  layout = updateButton(layout, 'ok', { label: '' });
  assert.equal(buttonsOf(layout).find((b) => b.id === 'ok').label, 'A', 'empty label shows the key');
  layout = updateButton(layout, 'ok', { label: 'とても長いラベルの名前です' });
  assert.equal([...buttonsOf(layout).find((b) => b.id === 'ok').label].length, 10);
  // A captured key of a plugin, not in the list.
  layout = updateButton(layout, 'cancel', { key: { code: 'Numpad7', key: '7', keyCode: 103 } });
  assert.deepEqual(buttonsOf(layout).find((b) => b.id === 'cancel').key, { code: 'Numpad7', key: '7', keyCode: 103 });
  // Bad keys are refused (the old key stays).
  layout = updateButton(layout, 'cancel', { key: { input: 'a b' } });
  assert.equal(buttonsOf(layout).find((b) => b.id === 'cancel').key.code, 'Numpad7');
  // What a keyboard-key button holds in MZ: the keyMapper name of its keyCode, if any.
  const input = { keyMapper: { 13: 'ok', 81: 'pageup', 65: 'myPluginKey' }, gamepadMapper: { 0: 'ok', 8: 'menu' } };
  assert.deepEqual(heldNames({ input: 'shift' }, input), ['shift']);
  assert.deepEqual(heldNames({ code: 'KeyQ', key: 'q', keyCode: 81 }, input), ['pageup']);
  assert.deepEqual(heldNames({ code: 'KeyB', key: 'b', keyCode: 66 }, input), []);
  const choices = inputChoices(input).map((c) => c.name);
  assert.ok(['ok', 'escape', 'shift', 'menu', 'pageup', 'pagedown', 'up', 'down', 'left', 'right', 'control', 'tab'].every((n) => choices.includes(n)));
  assert.ok(choices.includes('myPluginKey'), 'names a plugin adds to keyMapper are offered');
});

test('custom buttons survive a reload; the D-pad can be hidden; reset brings the defaults back', () => {
  const storage = memoryStorage();
  let layout = loadPcLayout(storage);
  layout = addButton(layout, { key: { code: 'KeyZ', key: 'z', keyCode: 90 }, label: 'Z' }).layout;
  layout = removeButton(layout, 'pageup');
  layout = updateButton(layout, 'ok', { label: 'OK' });
  layout = normalizePcLayout({ ...layout, dpadVisible: false, landscape: { ...(layout.landscape || {}), b6: { x: 0.3, y: -0.2, s: 1.2 } } });
  assert.ok(savePcLayout(layout, true, storage));
  const again = loadPcLayout(storage);
  assert.deepEqual(again, layout);
  assert.deepEqual(buttonsOf(again).map((b) => [b.id, b.label]), [['ok', 'OK'], ['cancel', 'キャンセル'], ['dash', 'ダッシュ'], ['pagedown', '次 ▶'], ['b6', 'Z']]);
  assert.equal(again.dpadVisible, false);
  assert.deepEqual(again.landscape.b6, { x: 0.3, y: -0.2, s: 1.2 });
  const stored = JSON.parse(storage.getItem(PC_LAYOUT_KEY));
  assert.ok(stored.buttons.every((b) => b.id && b.label && b.key), 'button definitions stored with id, label, key');
  const reset = resetLayout({ ...again, visible: false });
  assert.deepEqual(reset, { version: 2, visible: false });
  assert.deepEqual(buttonsOf(reset), DEFAULT_BUTTONS);
  savePcLayout(resetLayout(again), true, storage);
  assert.equal(storage.getItem(PC_LAYOUT_KEY), null, 'defaults are not stored');
});

test('old or broken data reads as the default buttons; the 3DS layout is not touched', () => {
  const layout3ds = JSON.stringify({ version: 1, items: { dpad: { x: 0.1, y: 0, s: 1 } } });
  for (const bad of ['{not json', '"text"', '[1,2]', 'null', JSON.stringify({ version: 99, buttons: [{ id: 'x', label: 'X', key: { input: 'ok' } }] }),
    JSON.stringify({ version: 2, buttons: 'oops' }), JSON.stringify({ version: 2, buttons: { 0: {} } })]) {
    const storage = memoryStorage({ [PC_LAYOUT_KEY]: bad, [LAYOUT_KEY]: layout3ds });
    const layout = loadPcLayout(storage);
    assert.deepEqual(buttonsOf(layout), DEFAULT_BUTTONS, bad);
    assert.equal(layout.dpadVisible, undefined, bad);
    assert.equal(storage.getItem(LAYOUT_KEY), layout3ds);
  }
  // Broken entries in a list are dropped one by one (duplicate ids, the D-pad id, bad keys).
  const mixed = normalizePcLayout({ version: 2, buttons: [
    { id: 'a', label: 'A', key: { input: 'ok' } }, { id: 'a', label: 'dup', key: { input: 'ok' } }, { id: 'dpad', label: 'D', key: { input: 'up' } },
    { id: 'BAD ID', label: 'x', key: { input: 'ok' } }, { id: 'c', label: 'C', key: { keyCode: 0 } }, { id: 'd', label: 5, key: { code: 'KeyD', key: 'd', keyCode: 68 } }, 7] });
  assert.deepEqual(mixed.buttons, [{ id: 'a', label: 'A', key: { input: 'ok' } }, { id: 'd', label: 'D', key: { code: 'KeyD', key: 'd', keyCode: 68 } }]);
  // Version 1 (fixed buttons): default buttons, its places and visibility kept.
  const v1 = loadPcLayout(memoryStorage({ [PC_LAYOUT_KEY]: JSON.stringify({ version: 1, visible: false, landscape: { ok: { x: 0.05, y: 0, s: 1.2 } }, buttons: [] }) }));
  assert.deepEqual(v1, { version: 2, visible: false, landscape: { ok: { x: 0.05, y: 0, s: 1.2 } } });
  assert.deepEqual(buttonsOf(v1), DEFAULT_BUTTONS);
});

test('added buttons start off the game picture and apart from the other buttons (first four)', () => {
  let layout = normalizePcLayout(null);
  for (let i = 0; i < 4; i++) layout = addButton(layout).layout;
  for (const [w, h] of [[852, 393], [393, 852]]) {
    const game = gameRect(w, h);
    const rects = [DPAD.id, ...buttonsOf(layout).map((b) => b.id)].map((id) => [id, placeOf(layout, id, w, h)]);
    for (const [id, r] of rects) assert.ok(!overlaps(r, game), `${id} on the game at ${w}x${h}`);
    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) assert.ok(!overlap2(rects[i][1], rects[j][1]), `${rects[i][0]} / ${rects[j][0]} at ${w}x${h}`);
    }
  }
});
