// PC tab: tags, search, sort (web/gaemboy3ds-pc-library.js), the PC's list and the user's changes
// (web/gaemboy3ds-lan.js), and how the launch test judges a game (scripts/lan-play-smoke.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { facets, filterGames, keyLabel, keyMatches, loadView, normalizeTitle, saveView, sortGames, VIEW_KEY } from '../web/gaemboy3ds-pc-library.js';
import { cleanLanLibrary, fetchLanGames, postLanMeta } from '../web/gaemboy3ds-lan.js';
import { judge, MUTE, PROBE } from '../scripts/lan-play-smoke.mjs';

const game = (id, title, auto, more = {}) => ({ id, title, engine: auto.engine || 'MZ', check: false, auto, state: '未プレイ', fav: false, tags: [], added: 0, played: 0, ...more });
const GAMES = [
  game('a', 'ルルカのおつかい', { engine: 'MV', run: '遊べる', lang: '日本語', size: '軽い', place: 'ゲーム' }, { played: 300, added: 10, tags: ['u1'] }),
  game('b', 'ＡＢＣ Quest', { engine: 'MZ', run: '要確認', lang: '英語', size: '重い', place: 'ゲーム2' }, { played: 100, added: 30, fav: true }),
  game('c', '片桐さんは僕に冷たい。', { engine: 'MV', run: '遊べる', lang: '日本語', size: '普通', place: 'ゲーム4' }, { added: 20, state: 'クリア', tags: ['u1', 'u2'] }),
  game('d', 'あなたの妻の不貞な日常', { engine: 'MZ', run: '非対応', lang: '日本語', size: '軽い', place: 'ゲーム' }, { played: 200, state: 'プレイ中' }),
];

test('search: full / half width, case, katakana / hiragana, spaces and marks do not matter', () => {
  assert.equal(normalizeTitle('ＡＢＣ　Ｑｕｅｓｔ'), 'abcquest');
  assert.equal(normalizeTitle('ルルカ'), normalizeTitle('るるか'));
  assert.equal(normalizeTitle('ﾙﾙｶ'), 'るるか');
  assert.equal(normalizeTitle('片桐さん・は「僕」に'), '片桐さんは僕に');
  const ids = (q) => filterGames(GAMES, { q }).map((g) => g.id);
  assert.deepEqual(ids('るるか'), ['a']);
  assert.deepEqual(ids('abc quest'), ['b'], 'several words: all of them');
  assert.deepEqual(ids('ｶﾀｷﾞﾘ'), [], 'kanji are not guessed from kana');
  assert.deepEqual(ids('片桐 冷たい'), ['c']);
  assert.deepEqual(ids(''), ['a', 'b', 'c', 'd']);
});

test('tags: several chosen tags show the games having all of them; states, お気に入り and own tags too', () => {
  const ids = (keys) => filterGames(GAMES, { keys }).map((g) => g.id);
  assert.deepEqual(ids(['engine:MV']), ['a', 'c']);
  assert.deepEqual(ids(['engine:MV', 'size:軽い']), ['a']);
  assert.deepEqual(ids(['lang:日本語', 'run:遊べる']), ['a', 'c']);
  assert.deepEqual(ids(['engine:MV', 'engine:MZ']), [], 'all of them, even in one group');
  assert.deepEqual(ids(['state:クリア']), ['c']);
  assert.deepEqual(ids(['state:未プレイ']), ['a', 'b']);
  assert.deepEqual(ids(['fav']), ['b']);
  assert.deepEqual(ids(['user:u1']), ['a', 'c']);
  assert.deepEqual(ids(['user:u1', 'user:u2']), ['c']);
  assert.deepEqual(filterGames(GAMES, { keys: ['user:u1'], q: 'るるか' }).map((g) => g.id), ['a']);
  assert.equal(keyMatches(GAMES[0], 'place:ゲーム'), true);
  assert.equal(keyMatches(GAMES[0], 'place:ゲーム2'), false);
});

test('sort: last played, added, title (Japanese order); never played last', () => {
  assert.deepEqual(sortGames(GAMES, 'played').map((g) => g.id), ['a', 'd', 'b', 'c']);
  assert.deepEqual(sortGames(GAMES, 'added').map((g) => g.id), ['b', 'c', 'a', 'd']);
  assert.deepEqual(sortGames(GAMES, 'title').map((g) => g.id), ['b', 'd', 'a', 'c'], 'kana before kanji (ICU ja)');
  assert.deepEqual(GAMES.map((g) => g.id), ['a', 'b', 'c', 'd'], 'the list itself is not changed');
});

test('tag buttons: by group, with counts; fixed orders where there is one; own tags by name', () => {
  const tags = [{ id: 'u1', name: 'RPG' }, { id: 'u2', name: '短い' }];
  const f = facets(GAMES, tags);
  assert.deepEqual(f.map((x) => x.group), ['state', 'user', 'run', 'engine', 'lang', 'size', 'place']);
  assert.deepEqual(f[0].items.map((i) => [i.key, i.count]), [['state:未プレイ', 2], ['state:プレイ中', 1], ['state:クリア', 1], ['fav', 1]]);
  assert.deepEqual(f[1].items.map((i) => [i.label, i.count, i.user]), [['RPG', 2, true], ['短い', 1, true]]);
  assert.deepEqual(f[2].items.map((i) => i.label), ['遊べる', '要確認', '非対応']);
  assert.deepEqual(f.find((x) => x.group === 'size').items.map((i) => i.label), ['軽い', '普通', '重い']);
  assert.deepEqual(f.find((x) => x.group === 'place').items.map((i) => i.label), ['ゲーム', 'ゲーム2', 'ゲーム4']);
  assert.equal(keyLabel('user:u2', tags), '短い');
  assert.equal(keyLabel('user:u9', tags), '（消したタグ）');
  assert.equal(keyLabel('engine:MV', tags), 'MV');
  assert.equal(keyLabel('fav', tags), '★お気に入り');
});

test('the current choice stays on this device; broken data gives the defaults', () => {
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  assert.deepEqual(loadView(storage), { keys: [], q: '', sort: 'played', open: false });
  saveView({ keys: ['engine:MV'], q: 'る', sort: 'title', open: true }, storage);
  assert.deepEqual(loadView(storage), { keys: ['engine:MV'], q: 'る', sort: 'title', open: true });
  store.set(VIEW_KEY, '{"keys":"x","sort":"bad"}');
  assert.deepEqual(loadView(storage), { keys: [], q: '', sort: 'played', open: false });
  store.set(VIEW_KEY, '{broken');
  assert.deepEqual(loadView(storage).keys, []);
});

test('PC list: /api/library with tags (older PCs: /api/games); everything cleaned', async () => {
  const lib = cleanLanLibrary({
    games: [{ id: 'abc123', title: 'T', engine: 'MV', auto: { engine: 'MV', run: '遊べる', evil: 'x' }, state: 'クリア', fav: true, tags: ['u1', 5], added: '7', played: 9 },
      { id: 'BAD ID', title: 'x' }, { id: 'zz', title: 'Z', state: 'ハッキング' }],
    tags: [{ id: 'u1', name: 'RPG' }, { id: 'x1', name: 'bad' }],
    filters: [{ id: 'f1', name: 'MVだけ', keys: ['engine:MV'], q: '', sort: 'title' }, { id: 'nope' }],
  });
  assert.deepEqual(lib.games[0], { id: 'abc123', title: 'T', engine: 'MV', check: false, auto: { engine: 'MV', run: '遊べる' }, state: 'クリア', fav: true, tags: ['u1'], added: 7, played: 9 });
  assert.equal(lib.games[1].state, '未プレイ');
  assert.equal(lib.games[1].auto.engine, 'MZ');
  assert.deepEqual(lib.tags, [{ id: 'u1', name: 'RPG' }]);
  assert.deepEqual(lib.filters, [{ id: 'f1', name: 'MVだけ', keys: ['engine:MV'], q: '', sort: 'title' }]);
  const asked = [];
  const old = async (url) => { asked.push(String(url)); return String(url).endsWith('library') ? new Response('', { status: 404 }) : Response.json([{ id: 'g1', title: 'G' }]); };
  const r = await fetchLanGames('https://192.168.1.10:8765/', 't', old);
  assert.deepEqual(asked, ['https://192.168.1.10:8765/api/library', 'https://192.168.1.10:8765/api/games']);
  assert.equal(r.games[0].id, 'g1');
  assert.deepEqual(r.tags, []);
});

test('the user\'s changes go to the PC with the token and X-LAN-Play; the whole list comes back', async () => {
  const sent = [];
  const ok = async (url, init) => { sent.push([String(url), init]); return Response.json({ games: [{ id: 'g1', title: 'G', state: 'クリア' }], tags: [], filters: [], result: { id: 'u3', name: 'x' } }); };
  const r = await postLanMeta('https://192.168.1.10:8765/', 'v1.2.b', { op: 'state', ids: ['g1'], state: 'クリア' }, ok);
  assert.equal(r.status, 'ok');
  assert.equal(r.games[0].state, 'クリア');
  assert.deepEqual(r.result, { id: 'u3', name: 'x' });
  assert.equal(sent[0][0], 'https://192.168.1.10:8765/api/meta');
  assert.equal(sent[0][1].method, 'POST');
  assert.equal(sent[0][1].headers.Authorization, 'Bearer v1.2.b');
  assert.equal(sent[0][1].headers['X-LAN-Play'], '1');
  assert.deepEqual(JSON.parse(sent[0][1].body), { op: 'state', ids: ['g1'], state: 'クリア' });
  assert.equal((await postLanMeta('https://x/', 't', {}, async () => new Response('', { status: 401 }))).status, 'login');
  assert.equal((await postLanMeta('https://x/', 't', {}, async () => new Response('{}', { status: 400 }))).status, 'bad');
  assert.equal((await postLanMeta('https://x/', 't', {}, async () => { throw new TypeError('x'); })).status, 'offline');
});

test('launch test: past Scene_Boot without errors is ok; errors, missing files or a stuck splash are 要確認; else 非対応', () => {
  const title = { name: 'Scene_Title', started: true, error: '' };
  assert.deepEqual(judge({ probe: title }), { status: 'ok', reason: '' });
  assert.deepEqual(judge({ probe: { ...title, name: 'Scene_Map' } }).status, 'ok');
  assert.equal(judge({ probe: title, errors: ['TypeError: x is undefined'] }).status, 'check');
  assert.match(judge({ probe: title, missing: ['img/a.png', 'img/b.png'] }).reason, /読めないファイル 2件: img\/a.png/);
  assert.deepEqual(judge({ probe: { name: 'Scene_Splash', started: false, error: '' }, timedOut: true }).status, 'check');
  assert.match(judge({ probe: { name: 'Scene_Boot', started: true, error: '' }, timedOut: true }).reason, /制限時間内にタイトル画面まで進まない/);
  assert.equal(judge({ probe: null, timedOut: true, errors: ['ReferenceError: require is not defined'] }).status, 'fail');
  assert.match(judge({ probe: { name: 'Scene_Title', started: true, error: 'Failed to load: img/x.png' } }).reason, /エラー表示: Failed to load/);
  assert.equal(judge({ loadFailed: 'net::ERR_FAILED' }).status, 'fail');
  assert.match(MUTE, /gain\.value = 0/);
  assert.match(MUTE, /suspend\(\)/);
  assert.match(MUTE, /muted = true/);
  assert.match(PROBE, /_errorPrinter/);
});
