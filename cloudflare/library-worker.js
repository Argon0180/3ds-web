// Private game library gate for the static-assets deployment (Workers Free, no D1/KV/R2).
//
// wrangler.jsonc sets `assets.run_worker_first` to ["/*", "!/<public file>", ...]: the public web app
// files listed one by one (exact paths, no wildcards) are served directly as static assets and never
// invoke this Worker; every other path, the library included, runs this code first. Library files
// are only read through env.ASSETS after the session cookie is verified, so knowing or guessing a
// URL is not enough.
//
// Secrets (wrangler secret put, never committed):
//   LIBRARY_PASS_SHA256  hex SHA-256 of the normalized passphrase
//   LIBRARY_SESSION_KEY  random key (>= 32 bytes, base64/hex text) signing session cookies
// Missing secrets fail closed (503).

const COOKIE = '__Host-gb3ds_lib';
const SESSION_DAYS = 30;
const PRIVATE_PREFIX = '/library';
const enc = new TextEncoder();

const PRIVATE_HEADERS = {
  'Cache-Control': 'private, no-store, max-age=0',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-GB3DS-Gate': '1',
};

function json(status, body, extra = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...PRIVATE_HEADERS, 'Content-Type': 'application/json; charset=utf-8', ...extra },
  });
}

// Uppercase, drop spaces and hyphens: the passphrase is shown in groups for typing on a phone.
export function normalizePassphrase(text) {
  return String(text || '').toUpperCase().replace(/[\s-]+/g, '');
}

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)))
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function equalBytes(a, b) {
  if (a.byteLength !== b.byteLength) return false;
  if (crypto.subtle.timingSafeEqual) return crypto.subtle.timingSafeEqual(a, b);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

async function hmacKey(env) {
  return crypto.subtle.importKey('raw', enc.encode(env.LIBRARY_SESSION_KEY), { name: 'HMAC', hash: 'SHA-256' },
    false, ['sign', 'verify']);
}

export async function makeSession(env, now = Date.now()) {
  const exp = Math.floor(now / 1000) + SESSION_DAYS * 86400;
  const sig = await crypto.subtle.sign('HMAC', await hmacKey(env), enc.encode(`v1.${exp}`));
  return { value: `v1.${exp}.${b64url(sig)}`, exp };
}

export async function verifySession(env, request, now = Date.now()) {
  const cookie = request.headers.get('Cookie') || '';
  const match = cookie.split(/;\s*/).find((part) => part.startsWith(`${COOKIE}=`));
  if (!match) return false;
  const [version, expText, sig] = match.slice(COOKIE.length + 1).split('.');
  const exp = Number(expText);
  if (version !== 'v1' || !Number.isInteger(exp) || exp * 1000 <= now || !sig) return false;
  const expected = new Uint8Array(await crypto.subtle.sign('HMAC', await hmacKey(env), enc.encode(`v1.${exp}`)));
  return equalBytes(enc.encode(b64url(expected)), enc.encode(sig));
}

const configured = (env) => /^[0-9a-f]{64}$/.test(env.LIBRARY_PASS_SHA256 || '') &&
  String(env.LIBRARY_SESSION_KEY || '').length >= 32 && !!env.ASSETS;

// Only same-origin page scripts may log in or out (no cross-site form posts).
function sameOrigin(request, url) {
  const origin = request.headers.get('Origin');
  return origin === url.origin && request.headers.get('Sec-Fetch-Site') !== 'cross-site';
}

async function login(request, env, url) {
  if (request.method !== 'POST') return json(405, { error: 'POSTのみ' }, { Allow: 'POST' });
  if (!sameOrigin(request, url)) return json(403, { error: '別サイトからのログインは拒否しました。' });
  let body;
  try {
    const text = await request.text();
    if (text.length > 1024) throw new Error('too long');
    body = JSON.parse(text);
  } catch { return json(400, { error: '不正な要求です。' }); }
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(normalizePassphrase(body.passphrase))));
  if (!equalBytes(enc.encode(hex(digest)), enc.encode(env.LIBRARY_PASS_SHA256))) {
    return json(401, { error: '合言葉が違います。' });
  }
  const session = await makeSession(env);
  return json(200, { ok: true, expires: session.exp * 1000 }, {
    'Set-Cookie': `${COOKIE}=${session.value}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${SESSION_DAYS * 86400}`,
  });
}

function logout(request, url) {
  if (request.method !== 'POST') return json(405, { error: 'POSTのみ' }, { Allow: 'POST' });
  if (!sameOrigin(request, url)) return json(403, { error: '別サイトからの要求は拒否しました。' });
  return json(200, { ok: true }, { 'Set-Cookie': `${COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0` });
}

async function privateFile(request, env, url, path) {
  if (!['GET', 'HEAD'].includes(request.method)) return json(405, { error: 'GETのみ' }, { Allow: 'GET, HEAD' });
  if (!(await verifySession(env, request))) return json(401, { error: 'ログインが必要です。' });
  // Fresh request: no cookies or conditional/range headers are forwarded to the asset store.
  const asset = await env.ASSETS.fetch(new Request(new URL(path, url.origin), { method: request.method }));
  if (!asset.ok) return json(asset.status === 404 ? 404 : 502, { error: 'ファイルがありません。' });
  const headers = new Headers(PRIVATE_HEADERS);
  headers.set('Content-Type', path.endsWith('.json') ? 'application/json; charset=utf-8' : 'application/octet-stream');
  const length = asset.headers.get('Content-Length');
  if (length) headers.set('Content-Length', length);
  return new Response(asset.body, { status: 200, headers });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    // Reject anything that could be decoded or normalized into a different asset path.
    if (/[%\\]|\/\/|\/\.\.?(?:\/|$)/.test(path) || path.length > 512) return json(400, { error: '不正なパスです。' });
    const lower = path.toLowerCase();
    if (lower === '/auth/login' || lower === '/auth/logout' || lower === '/auth/status' ||
        lower === PRIVATE_PREFIX || lower.startsWith(`${PRIVATE_PREFIX}/`) || lower.startsWith(`${PRIVATE_PREFIX}.`)) {
      if (!configured(env)) return json(503, { error: '非公開ライブラリは未設定です。' });
      if (lower === '/auth/login') return login(request, env, url);
      if (lower === '/auth/logout') return logout(request, url);
      if (lower === '/auth/status') return json(200, { loggedIn: await verifySession(env, request) });
      if (path !== lower || !/^\/library\/[a-z0-9_-]+(?:\/[a-z0-9_-]+)?\.(?:json|bin)$/.test(path)) {
        return json(404, { error: 'ありません。' });
      }
      return privateFile(request, env, url, path);
    }
    if (!env.ASSETS) return new Response('Not found', { status: 404 });
    // Other public files that are not in the exempt list (license notices, "/"): plain pass-through.
    const response = await env.ASSETS.fetch(request);
    const out = new Response(response.body, response);
    out.headers.set('X-GB3DS-Gate', '1');
    return out;
  },
};
