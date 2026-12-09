// Home screen filter "3DS | PC": which machine a library item is for. Kinds made for PC games
// (RPG Maker MZ today, see gaemboy3ds-rpgmz.js) go under PC; everything else is a 3DS game.
export const PLATFORMS = ['3ds', 'pc'];
export const PLATFORM_LABELS = { '3ds': '3DS', pc: 'PC' };
export const PLATFORM_KEY = 'gb3ds-home-platform'; // the tab chosen last (display only)
const PC_KINDS = new Set(['rpgmz']);

export function platformOf(item) {
  const kind = item?.kind || item?.local?.kind;
  return PC_KINDS.has(kind) ? 'pc' : '3ds';
}

export function countByPlatform(items) {
  const counts = { '3ds': 0, pc: 0 };
  for (const item of items) counts[platformOf(item)]++;
  return counts;
}

export function loadPlatform(storage = globalThis.localStorage) {
  try {
    const value = storage?.getItem(PLATFORM_KEY);
    return PLATFORMS.includes(value) ? value : '3ds';
  } catch { return '3ds'; }
}

export function savePlatform(value, storage = globalThis.localStorage) {
  if (!PLATFORMS.includes(value)) return;
  try { storage?.setItem(PLATFORM_KEY, value); } catch { /* storage unavailable: not remembered */ }
}

export const EMPTY_TEXT = {
  '3ds': '3DSのゲームはまだありません。',
  pc: 'PCのゲームはまだありません。',
};
