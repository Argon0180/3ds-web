// Virtual buttons for PC games (web/gaemboy3ds-rpgmz-pad.js): layout storage separate from the 3DS
// layout, default places outside the game picture, D-pad directions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addButton, buttonsOf, DEFAULT_BUTTONS, DPAD, DPAD_DIRS, heldNames, inputChoices, KEYBOARD_KEYS, loadPcLayout, MAX_BUTTONS,
  GAME_KEY_RE, HOME, MENU, menuStyle, hasGameLayout, MAX_GAME_LAYOUTS, normalizePcLayout, PC_GAMES_KEY, readGameLayouts, unitOf, PC_LAYOUT_KEY, placeOf, removeButton, resetLayout, savePcLayout, updateButton,
} from '../web/gaemboy3ds-rpgmz-pad.js';

const BUTTON_IDS = [DPAD.id, ...DEFAULT_BUTTONS.map((b) => b.id)];
import { LAYOUT_KEY, loadLayout } from '../web/gaemboy3ds-layout.js';
import { readFileSync } from 'node:fs';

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

test('D-pad: the 3DS D-pad (four squares in a 3x3 grid of --k, same look, same touch rules)', () => {
  const css = (file) => readFileSync(new URL(`../web/${file}`, import.meta.url), 'utf8');
  const ui = css('gaemboy3ds-ui.css');
  const html = css('index.html');
  const page = css('rpgmz.html');
  const padJs = css('gaemboy3ds-rpgmz-pad.js');
  const touchJs = css('gaemboy3ds-touch.js');
  // the 3DS side this copies
  assert.match(html, /<div class="button-cross dpad"[^>]*>\s*<button type="button" class="north" data-button="4" aria-label="上">↑<\/button>\s*<button type="button" class="west" data-button="6" aria-label="左">←<\/button>\s*<button type="button" class="east" data-button="7" aria-label="右">→<\/button>\s*<button type="button" class="south" data-button="5" aria-label="下">↓<\/button>/);
  assert.match(ui, /\.button-cross \{ display: grid; grid-template: repeat\(3, var\(--k\)\) \/ repeat\(3, var\(--k\)\); place-items: center; \}/);
  assert.match(ui, /\.dpad button \{ width: calc\(var\(--k\) - 3px\); height: calc\(var\(--k\) - 3px\); border-radius: 9px; font-size: 18px !important; \}/);
  assert.match(ui, /--pad: #2b2c31;/); assert.match(ui, /--pad-line: #3c3e44;/); assert.match(ui, /--pad-press: #4a4d55;/);
  assert.match(ui, /--k: clamp\(28px, min\(\(100vw - 124px\) \/ 6,\s+\(var\(--vvh, 100dvh\) - var\(--play-top, max\(10px, var\(--safe-top\)\)\) - max\(6px, var\(--safe-bottom\)\) - \(min\(100vw, 560px\) - 16px\) \* 1\.2 - 66px\) \/ 5\.1\), 46px\);/);
  assert.match(ui, /@media \(orientation: landscape\) and \(max-height: 520px\) \{[\s\S]*?--k: clamp\(28px, 8vh, 40px\)/);
  assert.match(touchJs, /element\.setPointerCapture\(event\.pointerId\)/, '3DS: a press stays on its button while sliding');
  // the PC D-pad
  assert.deepEqual(DPAD_DIRS.map((d) => [d.cls, d.arrow, d.label, d.name]),
    [['north', '↑', '上', 'up'], ['west', '←', '左', 'left'], ['east', '→', '右', 'right'], ['south', '↓', '下', 'down']]);
  assert.match(page, /\.pad-button\.dpad \{[^}]*grid-template: repeat\(3, 1fr\) \/ repeat\(3, 1fr\)/);
  assert.match(page, /\.dpad \.dir \{ width: calc\(100% - 3px \* var\(--s\)\); height: calc\(100% - 3px \* var\(--s\)\);[^}]*border-radius: calc\(9px \* var\(--s\)\); background: #2b2c31; border: 1px solid #3c3e44;[^}]*font-size: calc\(18px \* var\(--s\)\)/);
  assert.match(page, /\.dpad \.dir\.pressed \{ background: #4a4d55; \}/);
  assert.match(page, /#pad \{ --k: clamp\(28px, min\(\(100vw - 124px\) \/ 6,\s+\(100dvh - \(var\(--safe-top\) \+ 12px\) - max\(6px, var\(--safe-bottom\)\) - \(min\(100vw, 560px\) - 16px\) \* 1\.2 - 66px\) \/ 5\.1\), 46px\); \}/);
  assert.match(page, /@media \(orientation: landscape\) and \(max-height: 520px\) \{ #pad \{ --k: clamp\(28px, 8vh, 40px\); \} \}/);
  // the other buttons: the 3DS ABXY family (opaque pad colours, 650 weight)
  assert.match(page, /\.pad-button \{[^}]*background: #2b2c31; border: 1px solid #3c3e44; color: #f2f3f5; font-weight: 650;/);
  assert.match(page, /\.pad-button\.pressed \{ background: #4a4d55; \}/);
  // touch rules: the button a touch starts on, kept while sliding; centre/corners do nothing
  assert.match(padJs, /closest\?\.\('\[data-dir\]'\)/);
  assert.doesNotMatch(padJs, /pointermove', \(event\) => \{\s*if \(!editing && isDpad/);
});

test('D-pad size: 3 x --k of the 3DS pad (iPhone 16 portrait and landscape)', () => {
  assert.equal(Math.round(unitOf(393, 852) * 100) / 100, 44.83); // (393 - 124) / 6
  assert.equal(Math.round(unitOf(393, 852, { top: 59, bottom: 34 }) * 100) / 100, 44.82); // height-limited with the safe areas
  assert.equal(Math.round(unitOf(852, 393) * 100) / 100, 31.44); // 8vh
  assert.equal(unitOf(1024, 768) <= 46, true);
  const layout = normalizePcLayout(null);
  assert.equal(Math.round(placeOf(layout, DPAD.id, 393, 852).width), 135); // 3 x 44.83
  assert.equal(Math.round(placeOf(layout, DPAD.id, 852, 393).width), 94);
  assert.equal(placeOf(layout, DPAD.id, 852, 393, undefined, 40).width, 120);
  // the user's size still applies
  const big = normalizePcLayout({ landscape: { dpad: { x: 0, y: 0, s: 1.5 } } });
  assert.equal(Math.round(placeOf(big, DPAD.id, 852, 393).width), 141);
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

// The menu button of rpgmz.html is where the 3DS play screen has its menu button (right end of the
// top bar; see menuRect), on iPhone 16 sizes with and without the safe areas.
function menuRect(w, h, safe = { top: 0, left: 0, right: 0 }) {
  const L = Math.max(8, safe.left), R = Math.max(8, safe.right);
  const right = Math.max(R + 2, (w - L + R) / 2 - 278);
  return { left: w - right - 44, top: safe.top + 12, width: 44, height: 40 };
}
const SAFE = { portrait: { top: 59, left: 0, right: 0 }, landscape: { top: 0, left: 59, right: 59 } };

test('menu button: same place, size and look as the 3DS menu button', () => {
  const css = (file) => readFileSync(new URL(`../web/${file}`, import.meta.url), 'utf8');
  const ui = css('gaemboy3ds-ui.css');
  const page = css('rpgmz.html');
  // the 3DS rules this is measured from
  assert.match(ui, /--play-top: calc\(var\(--safe-top\) \+ 12px\)/);
  assert.match(ui, /grid-template-columns: 44px 1fr 44px; align-items: center;\s+height: 40px; background: #212327; border-radius: 12px; padding: 0 2px;/);
  assert.match(ui, /body\.playing main \{[^}]*max-width: 560px/);
  assert.match(ui, /padding: var\(--play-top\) max\(8px, var\(--safe-right\)\)\s+max\(6px, var\(--safe-bottom\)\) max\(8px, var\(--safe-left\)\)/);
  const rule = page.match(/#menu-btn, #home-btn \{[^}]*\}/)[0] + page.match(/#menu-btn \{[^}]*\}/)[0];
  for (const part of ['top: calc(var(--safe-top) + 12px)', 'width: 44px; height: 40px', 'background: #212327',
    'calc((100vw - max(8px, var(--safe-left)) + max(8px, var(--safe-right))) / 2 - 278px)', 'calc(max(8px, var(--safe-right)) + 2px)']) {
    assert.ok(rule.includes(part), part);
  }
  assert.match(page, /<button id="menu-btn"[^>]*><svg><use href="#i-more"\/><\/svg><\/button>/);
  assert.match(page, /<symbol id="i-more"/);
  // The menu: the 3DS sheet classes.
  assert.match(page, /<dialog id="menu" class="sheet"/);
  assert.match(page, /id="menu-close" type="button" class="return-button"/);
  // the adjust panel starts below the menu button, which can be moved in that mode too
  assert.match(page, /#pad-editor \{[^}]*top: calc\(env\(safe-area-inset-top\) \+ 60px\)/);
  // Where that puts it (portrait 393 wide: the right edge; landscape 852: the end of the 560 px bar).
  assert.deepEqual(menuRect(393, 852), { left: 339, top: 12, width: 44, height: 40 });
  assert.deepEqual(menuRect(852, 393), { left: 660, top: 12, width: 44, height: 40 });
  assert.deepEqual(menuRect(852, 393, SAFE.landscape), { left: 660, top: 12, width: 44, height: 40 });
});

test('menu button: apart from the default virtual buttons, with and without the safe areas', () => {
  const layout = normalizePcLayout(null);
  // iPhone 16 and 16 Pro Max (and SE portrait); a 667 px wide landscape screen puts the 3DS bar's end over PageUp.
  for (const [w, h] of [[393, 852], [852, 393], [375, 667], [430, 932], [932, 430]]) {
    const o = w >= h ? 'landscape' : 'portrait';
    for (const safe of [undefined, SAFE[o]]) {
      const m = menuRect(w, h, safe);
      for (const id of BUTTON_IDS) {
        const p = placeOf(layout, id, w, h);
        // the virtual buttons ignore the safe areas: compare with both
        assert.ok(!overlap2(m, p), `${w}x${h} ${safe ? 'safe' : ''} menu vs ${id}`);
      }
    }
  }
});

test('menu button: moved and resized in the PC adjust mode, stored with the PC layout only', () => {
  const storage = memoryStorage({ [LAYOUT_KEY]: '{"items":{"menu":{"x":0.1,"y":0,"s":1}}}' });
  let layout = normalizePcLayout(null);
  assert.deepEqual(menuStyle(layout, 393, 852), { translate: '', scale: '' });
  layout = normalizePcLayout({ ...layout, portrait: { [MENU.id]: { x: -0.1, y: 0.05, s: 1.2 } } });
  assert.deepEqual(menuStyle(layout, 393, 852), { translate: '-39.3px 42.6px', scale: '1.2' });
  assert.deepEqual(menuStyle(layout, 852, 393), { translate: '', scale: '' }, 'landscape is separate');
  savePcLayout(layout, true, storage);
  assert.deepEqual(JSON.parse(storage.map.get(PC_LAYOUT_KEY)).portrait.menu, { x: -0.1, y: 0.05, s: 1.2 });
  assert.equal(storage.map.get(LAYOUT_KEY), '{"items":{"menu":{"x":0.1,"y":0,"s":1}}}', '3DS layout untouched');
  assert.deepEqual(loadPcLayout(storage).portrait.menu, { x: -0.1, y: 0.05, s: 1.2 });
  // not a button: cannot be removed, renamed or taken by an added or stored button
  assert.deepEqual(removeButton(layout, MENU.id).portrait.menu, { x: -0.1, y: 0.05, s: 1.2 });
  assert.ok(!buttonsOf(addButton(layout, { id: MENU.id }).layout).some((b) => b.id === MENU.id));
  assert.ok(!buttonsOf(normalizePcLayout({ buttons: [...DEFAULT_BUTTONS, { id: 'menu', label: 'x', key: { input: 'ok' } }] })).some((b) => b.id === 'menu'));
  assert.equal(resetLayout(layout).portrait, undefined, 'reset puts it back too');
});

test('stored layouts from before the menu button read the same (nothing erased)', () => {
  const stored = { version: 2, visible: true, landscape: { ok: { x: 0.01, y: -0.02, s: 1.1 }, pageup: { x: 0, y: 0.05, s: 1 } },
    portrait: { dpad: { x: 0.02, y: 0, s: 0.9 } } };
  const storage = memoryStorage({ [PC_LAYOUT_KEY]: JSON.stringify(stored) });
  assert.deepEqual(loadPcLayout(storage), stored);
});

// The home button (＜): the 3DS back button at the left end of the same bar.
function homeRect(w, h, safe = { top: 0, left: 0, right: 0 }) {
  const L = Math.max(8, safe.left), R = Math.max(8, safe.right);
  return { left: Math.max(L + 2, (w + L - R) / 2 - 278), top: safe.top + 12, width: 44, height: 40 };
}

test('home button: the 3DS back button (place, size, icon, confirmation) and apart from the virtual buttons', () => {
  const read = (file) => readFileSync(new URL(`../web/${file}`, import.meta.url), 'utf8');
  const page = read('rpgmz.html');
  const html = read('index.html');
  const ui = read('gaemboy3ds-ui.css');
  const js = read('gaemboy3ds-rpgmz-page.js');
  const ds = read('gaemboy3ds-page.js');
  // 3DS: ＜ first in the 44px | 1fr | 44px bar, a confirmation before leaving
  assert.match(html, /<header class="game-header">\s*<button id="leave-game" type="button" class="bar-button" data-adjust="back"[^>]*><svg><use href="#i-back"\/><\/svg><\/button>/);
  assert.match(ui, /grid-template-columns: 44px 1fr 44px/);
  assert.match(ds, /\$\('leave-game'\)\.onclick = \(\) => \$\('back-library'\)\.click\(\);/);
  assert.match(ds, /if \(!confirm\('ライブラリに戻りますか？ ゲーム内でセーブしていない進行/);
  // PC
  const symbol = (src) => src.match(/<symbol id="i-back"[^>]*>.*?<\/symbol>/)[0];
  assert.equal(symbol(page), symbol(html));
  assert.match(page, /<button id="home-btn" type="button" aria-label="ホームへ戻る" hidden><svg><use href="#i-back"\/><\/svg><\/button>/);
  assert.match(page, /#home-btn \{ left: max\(calc\(max\(8px, var\(--safe-left\)\) \+ 2px\),\s+calc\(\(100vw \+ max\(8px, var\(--safe-left\)\) - max\(8px, var\(--safe-right\)\)\) \/ 2 - 278px\)\); \}/);
  assert.match(js, /function goHome\(\) \{\s+if \(confirm\(`\$\{lan \? 'ゲーム一覧' : 'ホーム'\}に戻りますか？ ゲーム内でセーブしていない進行は失われます。`\)\) location\.href = home;/);
  assert.match(js, /\$\('home-btn'\)\.onclick = \(\) => \{ pad\?\.releaseAll\(\); goHome\(\); \};/);
  assert.deepEqual(homeRect(393, 852), { left: 10, top: 12, width: 44, height: 40 });
  assert.deepEqual(homeRect(852, 393), { left: 148, top: 12, width: 44, height: 40 });
  const layout = normalizePcLayout(null);
  for (const [w, h] of [[393, 852], [852, 393], [375, 667], [430, 932], [932, 430]]) {
    const o = w >= h ? 'landscape' : 'portrait';
    for (const safe of [undefined, SAFE[o]]) {
      for (const id of BUTTON_IDS) assert.ok(!overlap2(homeRect(w, h, safe), placeOf(layout, id, w, h)), `${w}x${h} home vs ${id}`);
    }
  }
  // adjusted like the menu button, never a removable button
  const moved = normalizePcLayout({ landscape: { [HOME.id]: { x: 0.05, y: 0.1, s: 1.1 } } });
  assert.deepEqual(menuStyle(moved, 852, 393, HOME.id), { translate: '42.6px 39.3px', scale: '1.1' });
  assert.deepEqual(removeButton(moved, HOME.id).landscape.home, { x: 0.05, y: 0.1, s: 1.1 });
  assert.ok(!buttonsOf(addButton(moved, { id: HOME.id }).layout).some((b) => b.id === HOME.id));
});

test('PC layouts are kept per game; the old shared layout is the start layout; the 3DS layout stays shared', () => {
  const shared = { version: 2, landscape: { ok: { x: 0.01, y: 0, s: 1.2 } },
    buttons: [...DEFAULT_BUTTONS, { id: 'b6', label: 'メニュー', key: { input: 'menu' } }] };
  const ds = '{"items":{"A":{"x":0.1,"y":0,"s":1}}}';
  const storage = memoryStorage({ [PC_LAYOUT_KEY]: JSON.stringify(shared), [LAYOUT_KEY]: ds });
  const A = 'lib:0123456789abcdef', B = 'lan:tsuma';
  // not adjusted yet: both start from the shared layout (the old one, kept as it was)
  assert.deepEqual(loadPcLayout(storage, A), shared);
  assert.deepEqual(loadPcLayout(storage, B), shared);
  assert.equal(hasGameLayout(A, storage), false);
  // A is adjusted: B does not change, nor the shared layout, nor the 3DS layout
  const a = removeButton(normalizePcLayout({ ...loadPcLayout(storage, A), portrait: { dpad: { x: 0.1, y: -0.05, s: 1.3 } } }), 'b6');
  assert.equal(savePcLayout(a, true, storage, A), true);
  assert.deepEqual(loadPcLayout(storage, A), a);
  assert.equal(buttonsOf(loadPcLayout(storage, A)).length, 5);
  assert.deepEqual(loadPcLayout(storage, B), shared);
  assert.equal(buttonsOf(loadPcLayout(storage, B)).length, 6);
  assert.equal(storage.map.get(PC_LAYOUT_KEY), JSON.stringify(shared));
  assert.equal(storage.map.get(LAYOUT_KEY), ds);
  assert.deepEqual(Object.keys(JSON.parse(storage.map.get(PC_GAMES_KEY))), [A]);
  // a game reset to the defaults stays at the defaults (not back to the shared layout)
  savePcLayout(resetLayout(loadPcLayout(storage, B)), true, storage, B);
  assert.deepEqual(loadPcLayout(storage, B), { version: 2 });
  // "この配置を他のPC作品の初期値にする": the shared start layout only; adjusted games keep theirs
  savePcLayout(a, true, storage);
  assert.deepEqual(loadPcLayout(storage, 'lib:fedcba9876543210'), a);
  assert.deepEqual(loadPcLayout(storage, B), { version: 2 });
  // bad keys and broken data
  assert.equal(savePcLayout(a, true, storage, 'x:../../evil'), false);
  for (const k of ['lib:', 'lan:a b', 'evil:x', 'lib:' + 'a'.repeat(41)]) assert.equal(GAME_KEY_RE.test(k), false, k);
  storage.map.set(PC_GAMES_KEY, '{"lib:abc":{"version":2},"bad key":{},"lan:x":5}');
  assert.deepEqual(readGameLayouts(storage), { 'lib:abc': { version: 2 } });
  storage.map.set(PC_GAMES_KEY, '{broken');
  assert.deepEqual(loadPcLayout(storage, A), a, 'broken per-game data reads as the shared start layout');
});

test('per-game layouts: at most MAX_GAME_LAYOUTS kept, the least recently saved go first', () => {
  const storage = memoryStorage();
  for (let i = 0; i < MAX_GAME_LAYOUTS + 3; i++) savePcLayout({ version: 2, dpadVisible: false }, true, storage, `lan:g${i}`);
  savePcLayout({ version: 2 }, true, storage, 'lan:g3'); // saved again: now the most recent
  const keys = Object.keys(readGameLayouts(storage));
  assert.equal(keys.length, MAX_GAME_LAYOUTS);
  assert.deepEqual(keys.slice(0, 2), ['lan:g4', 'lan:g5']);
  assert.equal(keys.at(-1), 'lan:g3');
});
