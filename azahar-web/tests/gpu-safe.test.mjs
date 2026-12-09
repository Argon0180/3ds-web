// The GPU safe mode must not be switched on when iOS frees the WebGL context of a backgrounded page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../web/gaemboy3ds-page.js', import.meta.url), 'utf8');
const body = src.match(/function lostInBackground\(state, hidden, now\) \{[\s\S]*?\n\}/)[0];
const grace = Number(src.match(/const BACKGROUND_GRACE_MS = (\d+);/)[1]);
const lostInBackground = new Function('BACKGROUND_GRACE_MS', `${body}; return lostInBackground;`)(grace);

test('a context lost while the page is hidden is a background loss', () => {
  assert.equal(lostInBackground({ hiddenAt: 100, shownAt: -1 }, true, 200), true);
});

test('a context lost right after coming back is a background loss', () => {
  assert.equal(lostInBackground({ hiddenAt: 100, shownAt: 60_000 }, false, 61_000), true);
});

test('a context lost long after coming back, or never hidden, is a GPU fault', () => {
  assert.equal(lostInBackground({ hiddenAt: 100, shownAt: 60_000 }, false, 60_000 + grace + 1), false);
  assert.equal(lostInBackground({ hiddenAt: -1, shownAt: -1 }, false, 1_000), false);
});

test('a background loss does not mark the game for safe mode, and safe mode can be cleared', () => {
  const handler = src.slice(src.indexOf("case 'gpu-lost':"), src.indexOf("case 'fatal':"));
  assert.ok(handler.indexOf('lostInBackground(') < handler.indexOf('markGpuSafe('));
  assert.match(src, /function clearGpuSafe\(file\)/);
  assert.match(src, /通常モードに戻す/);
});
