// "PCで遊ぶ（同じWi-Fi）": games served by a PC of the home network (azahar-web/scripts/lan-play-server.py)
// played inside this app, without downloading them and without leaving the app:
//  - the PC tab lists the PC's games (GET <server>/api/games) with "遊ぶ（PCから）";
//  - rpgmz.html?pc=<id> shows the game from rpgmz-lan/<id>/…, which offline-sw.js relays to the PC.
// The PC server must use https (init-tls) for the app on https. Login: the passphrase is sent once
// for a token (POST /api/token); only the token is kept (localStorage, and the cache gb3ds-lan for
// the Service Worker, which cannot read localStorage). Requests carry "Authorization: Bearer".
export const LAN_KEY = 'gb3ds-lan-play-address';
export const LAN_TOKEN_KEY = 'gb3ds-lan-play-token';
export const LAN_DEFAULT_PORT = 8765;
export const LAN_CACHE = 'gb3ds-lan';
export const LAN_ID_RE = /^[a-z0-9_.-]{1,32}$/;
export const OFFLINE_TEXT = 'PCのサーバーにつながりません（同じWi-Fiか、サーバーが起動しているか確認してください）。';

function privateHost(host) {
  if (host === 'localhost' || /\.local$/.test(host)) return true;
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  if (m.slice(1).some((n) => Number(n) > 255)) return false;
  return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

// "192.168.1.10", "192.168.1.10:8765", "https://my-pc.local:8765/" → "https://host:port/"; https
// unless http:// is written. null when it is not a home-network address (private IPv4, localhost
// or a .local name).
export function normalizeLanAddress(text) {
  let value = String(text || '').trim();
  if (!value) return null;
  if (!/^[a-z]+:\/\//i.test(value)) value = `https://${value}`;
  let url;
  try { url = new URL(value); } catch { return null; }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
  const host = url.hostname.toLowerCase();
  if (!privateHost(host)) return null;
  return `${url.protocol}//${host}:${url.port || LAN_DEFAULT_PORT}/`;
}

// The page of the PC that hands out its certificate (plain http on the next port).
export function certPageOf(address) {
  const url = new URL(address);
  return `http://${url.hostname}:${Number(url.port || LAN_DEFAULT_PORT) + 1}/`;
}

const read = (storage, key) => { try { return storage?.getItem(key) ?? null; } catch { return null; } };
const write = (storage, key, value) => {
  try { if (value === null) storage?.removeItem(key); else storage?.setItem(key, value); } catch { /* not remembered */ }
};

export function loadLanAddress(storage = globalThis.localStorage) {
  return normalizeLanAddress(read(storage, LAN_KEY));
}
export function saveLanAddress(address, storage = globalThis.localStorage) {
  write(storage, LAN_KEY, address);
}

// { base, token, expires } for this address, or null (another server, expired, broken).
export function loadLanToken(address, storage = globalThis.localStorage, now = Date.now()) {
  try {
    const data = JSON.parse(read(storage, LAN_TOKEN_KEY));
    if (!data || data.base !== address || typeof data.token !== 'string' || !/^v1\.\d+\.[\w-]+$/.test(data.token)) return null;
    if (!(data.expires * 1000 > now)) return null;
    return data;
  } catch { return null; }
}
export function saveLanToken(data, storage = globalThis.localStorage) {
  write(storage, LAN_TOKEN_KEY, data ? JSON.stringify({ base: data.base, token: data.token, expires: data.expires }) : null);
}

// The Service Worker's copy (cache gb3ds-lan, entry __lan-config next to offline-sw.js).
export async function syncWorkerConfig(data, appBase = new URL('./', location.href)) {
  if (!globalThis.caches) return;
  const key = new URL('__lan-config', appBase);
  const cache = await caches.open(LAN_CACHE);
  if (data) await cache.put(key, new Response(JSON.stringify({ base: data.base, token: data.token })));
  else await cache.delete(key);
}

async function timed(url, init = {}, timeoutMs = 6000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { cache: 'no-store', credentials: 'omit', mode: 'cors', signal: controller.signal, ...init });
  } finally {
    clearTimeout(timer);
  }
}

const AUTO_GROUPS = ['engine', 'run', 'lang', 'screen', 'size', 'place', 'source'];
const STATES = ['未プレイ', 'プレイ中', 'クリア'];
const text = (v, n = 80) => String(v ?? '').slice(0, n);
// One game of the PC's list, cleaned (the PC is trusted only as far as shapes and lengths go).
export function cleanLanGame(g) {
  const auto = {};
  for (const k of AUTO_GROUPS) if (g.auto && g.auto[k] != null) auto[k] = text(g.auto[k], 40);
  if (!auto.engine) auto.engine = g.engine === 'MV' ? 'MV' : 'MZ';
  return {
    id: g.id, title: text(g.title || g.id, 200), engine: g.engine === 'MV' ? 'MV' : 'MZ', check: g.check === true, auto,
    state: STATES.includes(g.state) ? g.state : '未プレイ', fav: g.fav === true,
    tags: Array.isArray(g.tags) ? g.tags.filter((t) => typeof t === 'string').slice(0, 200) : [],
    added: Number(g.added) || 0, played: Number(g.played) || 0,
  };
}
export function cleanLanLibrary(data) {
  const list = Array.isArray(data) ? data : Array.isArray(data?.games) ? data.games : [];
  const games = list.filter((g) => g && LAN_ID_RE.test(g.id)).map(cleanLanGame);
  const tags = (Array.isArray(data?.tags) ? data.tags : []).filter((t) => t && /^u\d{1,6}$/.test(t.id)).map((t) => ({ id: t.id, name: text(t.name, 30) }));
  const filters = (Array.isArray(data?.filters) ? data.filters : []).filter((f) => f && /^f\d{1,6}$/.test(f.id))
    .map((f) => ({ id: f.id, name: text(f.name, 30), keys: (Array.isArray(f.keys) ? f.keys : []).map((k) => text(k, 60)), q: text(f.q), sort: text(f.sort, 10) }));
  return { games, tags, filters };
}

// GET <base>api/library (older PCs: api/games) → { status: 'ok', games, tags, filters } | { status: 'login' } | { status: 'offline' }
export async function fetchLanGames(base, token, fetcher = timed) {
  let res;
  const get = (name) => fetcher(new URL(name, base), { headers: { Authorization: `Bearer ${token}` } });
  try {
    res = await get('api/library');
    if (res.status === 404) res = await get('api/games');
  } catch { return { status: 'offline' }; }
  if (res.status === 401) return { status: 'login' };
  if (!res.ok) return { status: 'offline' };
  try {
    return { status: 'ok', ...cleanLanLibrary(await res.json()) };
  } catch { return { status: 'offline' }; }
}

// POST <base>api/meta {op, ...}: the user's tags, states and saved filters, kept by the PC.
// → { status: 'ok', games, tags, filters, result } | { status: 'login' | 'bad' | 'offline' }
export async function postLanMeta(base, token, op, fetcher = timed) {
  let res;
  try {
    res = await fetcher(new URL('api/meta', base), { method: 'POST', body: JSON.stringify(op),
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'X-LAN-Play': '1' } });
  } catch { return { status: 'offline' }; }
  if (res.status === 401) return { status: 'login' };
  if (res.status === 400) return { status: 'bad' };
  if (!res.ok) return { status: 'offline' };
  try {
    const data = await res.json();
    return { status: 'ok', ...cleanLanLibrary(data), result: data.result ?? null };
  } catch { return { status: 'offline' }; }
}

// POST <base>api/token { passphrase } → { status: 'ok', token, expires } | 'bad' | 'offline'
export async function requestLanToken(base, passphrase, fetcher = timed) {
  let res;
  try {
    res = await fetcher(new URL('api/token', base), { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passphrase }) }, 15000);
  } catch { return { status: 'offline' }; }
  if (res.status === 401) return { status: 'bad' };
  if (!res.ok) return { status: 'offline' };
  try {
    const data = await res.json();
    return typeof data.token === 'string' ? { status: 'ok', token: data.token, expires: Number(data.expires) } : { status: 'offline' };
  } catch { return { status: 'offline' }; }
}

// Home screen part. onChange() is called whenever the list or the status changes.
export function createLan({ onChange = () => {}, storage = globalThis.localStorage } = {}) {
  const $ = (id) => document.getElementById(id);
  const state = { status: 'unset', games: [], tags: [], filters: [], address: loadLanAddress(storage) };
  const box = $('lan-play');
  const form = $('lan-form');
  const shown = (address) => address.replace(/^https:\/\/|\/$/g, '');

  function paint() {
    if (!box) return;
    const where = state.address ? shown(state.address) : '';
    const text = {
      unset: 'PCに置いたゲームを、ダウンロードせずにこの画面から遊べます。「設定」でPCのアドレスと合言葉を入れてください。',
      checking: `PC（${where}）に接続しています…`,
      ok: `PC（${where}）につながっています · ${state.games.length}本`,
      login: `PC（${where}）の合言葉を入れてください（「設定」）。`,
      offline: OFFLINE_TEXT,
    }[state.status];
    $('lan-status').textContent = text;
    $('lan-status').classList.toggle('bad', state.status === 'offline');
    $('lan-retry').hidden = !state.address || state.status === 'checking';
    const cert = $('lan-cert');
    cert.hidden = !state.address || state.status !== 'offline' || !state.address.startsWith('https:');
    if (state.address) cert.href = certPageOf(state.address);
    const direct = $('lan-direct');
    direct.hidden = !state.address;
    if (state.address) direct.href = state.address;
  }
  function set(changes) {
    Object.assign(state, changes);
    paint();
    onChange();
  }

  let seq = 0;
  async function refresh() {
    const my = ++seq;
    state.address = loadLanAddress(storage);
    if (!state.address) { await syncWorkerConfig(null).catch(() => {}); return set({ status: 'unset', games: [] }); }
    const token = loadLanToken(state.address, storage);
    if (!token) return set({ status: 'login', games: [] });
    set({ status: 'checking' });
    const result = await fetchLanGames(state.address, token.token);
    if (my !== seq) return undefined;
    if (result.status === 'login') {
      saveLanToken(null, storage);
      await syncWorkerConfig(null).catch(() => {});
    }
    if (result.status === 'ok') await syncWorkerConfig(token).catch(() => {});
    return set({ status: result.status, games: result.games || [], tags: result.tags || [], filters: result.filters || [] });
  }

  if (box) {
    const error = $('lan-error');
    const openForm = () => {
      form.hidden = false;
      error.textContent = '';
      $('lan-address').value = state.address ? shown(state.address) : '';
      $('lan-pass').value = '';
      ($('lan-address').value ? $('lan-pass') : $('lan-address')).focus();
    };
    $('lan-edit').onclick = () => { if (form.hidden) openForm(); else form.hidden = true; };
    $('lan-retry').onclick = () => refresh();
    $('lan-cancel').onclick = () => { form.hidden = true; };
    form.onsubmit = async (event) => {
      event.preventDefault();
      const address = normalizeLanAddress($('lan-address').value);
      if (!address) {
        error.textContent = '家のネットワークのアドレス（例: 192.168.1.10:8765）を入れてください。';
        return;
      }
      const pass = $('lan-pass').value;
      $('lan-pass').value = '';
      if (address !== state.address) { saveLanToken(null, storage); await syncWorkerConfig(null).catch(() => {}); }
      saveLanAddress(address, storage);
      if (pass.trim()) {
        error.textContent = '接続しています…';
        const r = await requestLanToken(address, pass);
        if (r.status === 'bad') { error.textContent = '合言葉が違います。'; return; }
        if (r.status !== 'ok') {
          error.textContent = OFFLINE_TEXT + (address.startsWith('https:') ? ' iPhoneでは、最初にPCの証明書を入れて信頼する必要があります。' : '');
          state.address = address;
          paint();
          return;
        }
        saveLanToken({ base: address, token: r.token, expires: r.expires }, storage);
      } else if (!loadLanToken(address, storage)) {
        error.textContent = '合言葉を入れてください。';
        return;
      }
      error.textContent = '';
      form.hidden = true;
      await refresh();
    };
  }
  paint();
  Promise.resolve().then(refresh); // after the caller has stored the returned object
  // A change of tags / state / saved filters: the PC answers with the whole list.
  async function meta(op) {
    const token = state.address && loadLanToken(state.address, storage);
    if (!token) return { status: 'login' };
    const r = await postLanMeta(state.address, token.token, op);
    if (r.status === 'ok') set({ games: r.games, tags: r.tags, filters: r.filters });
    return r;
  }
  return { state, refresh, meta };
}
