// Home screen switch "3DS | PC" (web/gaemboy3ds-platform.js, used by gaemboy3ds-cloud.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  countByPlatform, EMPTY_TEXT, loadPlatform, PLATFORM_KEY, platformOf, savePlatform,
} from '../web/gaemboy3ds-platform.js';

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return { map, getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)) };
}

test('library items are split by machine: RPG Maker MZ under PC, everything else under 3DS', () => {
  assert.equal(platformOf({ kind: 'rpgmz' }), 'pc');
  assert.equal(platformOf({ local: { kind: 'rpgmz' } }), 'pc', 'downloaded copy without the remote index');
  assert.equal(platformOf({ title: 'WARS', fileName: 'wars.cci' }), '3ds', 'items made before kinds existed');
  assert.equal(platformOf({ kind: 'something-new' }), '3ds');
  const items = [{ kind: 'rpgmz' }, {}, {}, { local: {} }, {}];
  assert.deepEqual(countByPlatform(items), { '3ds': 4, pc: 1 });
  assert.deepEqual(countByPlatform([]), { '3ds': 0, pc: 0 });
  assert.deepEqual(countByPlatform(new Map([['a', {}]]).values()), { '3ds': 1, pc: 0 });
});

test('the chosen tab is remembered under its own key only', () => {
  const storage = memoryStorage({ 'gb3ds-cloud-last': 'abc', 'gb3ds-touch-layout-v1': '{}' });
  assert.equal(loadPlatform(storage), '3ds', 'default');
  savePlatform('pc', storage);
  assert.equal(loadPlatform(storage), 'pc');
  savePlatform('nintendo', storage);
  assert.equal(storage.getItem(PLATFORM_KEY), 'pc', 'unknown values are ignored');
  assert.deepEqual([...storage.map.keys()].sort(), ['gb3ds-cloud-last', 'gb3ds-home-platform', 'gb3ds-touch-layout-v1']);
  assert.equal(storage.getItem('gb3ds-cloud-last'), 'abc');
  assert.equal(loadPlatform(memoryStorage({ [PLATFORM_KEY]: 'garbage' })), '3ds');
  const broken = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } };
  assert.equal(loadPlatform(broken), '3ds');
  assert.doesNotThrow(() => savePlatform('pc', broken));
});

test('home page has the 3DS | PC tabs, a count on each and an empty-side message', () => {
  const html = fs.readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
  const tabs = /<div id="platform-tabs"[^>]*role="tablist"[\s\S]*?<\/div>/.exec(html)?.[0];
  assert.ok(tabs, 'tablist present');
  const labels = [...tabs.matchAll(/role="tab" data-platform="([^"]+)"[^>]*>([^<]+)<span class="count"><\/span>/g)].map((m) => [m[1], m[2]]);
  assert.deepEqual(labels, [['3ds', '3DS'], ['pc', 'PC']]);
  assert.doesNotMatch(tabs, /CIA|ツクール/, 'tab names are machines, not formats');
  assert.match(html, /id="cloud-empty"/);
  assert.ok(EMPTY_TEXT['3ds'] && EMPTY_TEXT.pc);
  const css = fs.readFileSync(new URL('../web/gaemboy3ds-ui.css', import.meta.url), 'utf8');
  assert.match(css, /\.segmented button\[aria-selected="true"\]/);
});
