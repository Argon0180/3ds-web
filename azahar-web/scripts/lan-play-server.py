#!/usr/bin/env python3
"""Play the PC games (RPG Maker MZ) of this PC from a phone on the same Wi-Fi, without downloading.

Python standard library only. Serves, over plain http inside the home network:
  /                     login (passphrase) or the list of games
  /app/<file>           the play screen of the web app (rpgmz.html and its scripts, read from
                        azahar-web/web; virtual buttons and the ≡ menu included)
  /games/<id>/<path>    the browser part of a game (index.html and audio css data effects fonts icon
                        img js movies). Never the NW.js runtime, save/ or logs; nothing outside the
                        game folder.
  /api/...              game list and saves
Saves are kept on this PC in SAVE_DIR/<id>/ (default work/lan-saves/<id>/), one file per save in
the same format as the game's own save/*.rmmzsave. The game's save/ folder is only read: on the
first start of a game its *.rmmzsave files are copied into SAVE_DIR/<id>/ once.

Only clients with a private or loopback address are answered (X-Forwarded-For and similar headers
are ignored), the Host header must be an IP address, localhost or a name listed in the config
(against DNS rebinding), and everything but the login needs the session cookie (HttpOnly,
SameSite=Lax, so the link from the app's home works). Writes also need the header X-LAN-Play: 1 (no cross-site form can send it).

Config (JSON, keep it outside git, e.g. work/lan-play/config.json):
  { "port": 8765, "bind": "0.0.0.0", "passphrase": "...", "saveDir": "work/lan-saves",
    "hostNames": ["my-pc.local"],
    "games": [ { "id": "tsuma", "title": "Title", "path": "D:/Games/Some MZ game" } ] }
  id: 1-32 of a-z 0-9 - _ . Relative paths are relative to the config file's folder.

usage:
  lan-play-server.py [CONFIG]          start (CONFIG defaults to work/lan-play/config.json)
  lan-play-server.py init [CONFIG]     write a config template with a random passphrase"""
import base64
import hashlib
import hmac
import ipaddress
import json
import mimetypes
import os
import re
import secrets
import shutil
import socket
import sys
import threading
import time
import urllib.parse
from http import HTTPStatus
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
WEB = ROOT / 'azahar-web' / 'web'
DEFAULT_CONFIG = ROOT / 'work' / 'lan-play' / 'config.json'
COOKIE = 'gb3ds_lan'
SESSION_DAYS = 30
GAME_DIRS = ('audio', 'css', 'data', 'effects', 'fonts', 'icon', 'img', 'js', 'movies')
APP_FILES = ('rpgmz.html', 'gaemboy3ds-rpgmz-page.js', 'gaemboy3ds-rpgmz.js', 'gaemboy3ds-rpgmz-pad.js')
ID_RE = re.compile(r'^[a-z0-9_.-]{1,32}$')
SAVE_NAME_RE = re.compile(r'^(file(?:0|[1-9]\d{0,2})|global|config)$')
MAX_SAVE = 16 * 1024 * 1024
TYPES = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.ogg': 'audio/ogg',
    '.m4a': 'audio/mp4', '.wasm': 'application/wasm', '.woff': 'font/woff', '.woff2': 'font/woff2',
    '.ttf': 'font/ttf', '.otf': 'font/otf', '.webm': 'video/webm', '.mp4': 'video/mp4', '.txt': 'text/plain; charset=utf-8',
}

# Patches the game's StorageManager so saves go to this PC (/api/saves) instead of the browser.
# Injected into the game's index.html as it is served; the file on disk is not changed.
SAVE_SHIM = r"""<script>
(function () {
  var id = %s;
  var base = '/api/saves/' + encodeURIComponent(id) + '/';
  function call(method, name, body) {
    return fetch(base + (name ? encodeURIComponent(name) : ''), { method: method, body: body, cache: 'no-store',
      credentials: 'same-origin', headers: { 'X-LAN-Play': '1', 'Content-Type': 'text/plain; charset=utf-8' } });
  }
  function patch() {
    var SM = window.StorageManager;
    if (!SM || SM.__lan) return;
    SM.__lan = true;
    SM.isLocalMode = function () { return false; };
    SM.saveToForage = function (name, zip) {
      return call('PUT', name, zip).then(function (r) {
        if (!r.ok) throw new Error('save failed: HTTP ' + r.status);
        return SM.updateForageKeys();
      });
    };
    SM.loadFromForage = function (name) {
      return call('GET', name).then(function (r) {
        if (r.status === 404) return null;
        if (!r.ok) throw new Error('load failed: HTTP ' + r.status);
        return r.text();
      });
    };
    SM.forageExists = function (name) { return SM._forageKeys.indexOf(name) >= 0; };
    SM.removeForage = function (name) {
      return call('DELETE', name).then(function () { return SM.updateForageKeys(); });
    };
    SM.updateForageKeys = function () {
      SM._forageKeysUpdated = false;
      return call('GET', '').then(function (r) { return r.ok ? r.json() : []; }).then(function (names) {
        SM._forageKeys = names;
        SM._forageKeysUpdated = true;
        return 0;
      });
    };
    window.__lanSave = true;
  }
  // main.js adds the engine scripts one by one; they have all run before the window "load"
  // event, and the first scene (which reads the save list) starts after it.
  window.addEventListener('load', patch);
})();
</script>"""


# ---------------------------------------------------------------- pure checks (tested)
def client_allowed(address):
    """True for private (home network) and loopback addresses only."""
    try:
        ip = ipaddress.ip_address(str(address).split('%')[0])
    except ValueError:
        return False
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped:
        ip = ip.ipv4_mapped
    if ip.is_loopback:
        return True
    if ip.is_multicast or ip.is_unspecified or ip.is_reserved:
        return False
    if isinstance(ip, ipaddress.IPv4Address):
        return any(ip in ipaddress.ip_network(n) for n in ('10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '169.254.0.0/16'))
    return ip in ipaddress.ip_network('fc00::/7') or ip in ipaddress.ip_network('fe80::/10')


def host_allowed(host, names=()):
    """Host header: an IP address, localhost or a configured name (with an optional port)."""
    if not host:
        return False
    host = host.strip().lower()
    m = re.match(r'^\[([0-9a-f:.]+)\](?::\d{1,5})?$', host) or re.match(r'^([^:]+)(?::\d{1,5})?$', host)
    if not m:
        return False
    name = m.group(1)
    if name == 'localhost' or name in {n.lower() for n in names}:
        return True
    try:
        ipaddress.ip_address(name)
        return True
    except ValueError:
        return False


def safe_game_path(root, rel):
    """Maps a URL path below /games/<id>/ to a file of the game, or None. Only the browser part of
    the game is reachable; '..', absolute paths, drive letters, backslashes and links leaving the
    game folder are refused."""
    try:
        rel = urllib.parse.unquote(rel, errors='strict')
    except UnicodeDecodeError:
        return None
    if not rel or '\\' in rel or '\x00' in rel or rel.startswith('/') or ':' in rel:
        return None
    parts = rel.split('/')
    if any(p in ('', '.', '..') for p in parts):
        return None
    first = parts[0].lower()
    if not ((len(parts) == 1 and first == 'index.html') or (len(parts) > 1 and first in GAME_DIRS)):
        return None
    root = Path(root).resolve()
    target = (root / Path(*parts)).resolve()
    try:
        target.relative_to(root)
    except ValueError:
        return None
    return target if target.is_file() else None


def make_session(key, now=None):
    exp = int((now or time.time()) + SESSION_DAYS * 86400)
    sig = hmac.new(key, f'v1.{exp}'.encode(), hashlib.sha256).digest()
    return f'v1.{exp}.{base64.urlsafe_b64encode(sig).decode().rstrip("=")}'


def check_session(key, value, now=None):
    try:
        version, exp, sig = str(value).split('.')
        if version != 'v1' or int(exp) <= (now or time.time()):
            return False
    except ValueError:
        return False
    good = base64.urlsafe_b64encode(hmac.new(key, f'v1.{exp}'.encode(), hashlib.sha256).digest()).decode().rstrip('=')
    return hmac.compare_digest(good, sig)


def normalize_pass(text):
    return re.sub(r'[\s-]+', '', str(text or '')).upper()


# ---------------------------------------------------------------- config and saves
class Config:
    def __init__(self, path):
        self.path = Path(path).resolve()
        data = json.loads(self.path.read_text(encoding='utf-8-sig'))
        base = self.path.parent
        self.port = int(data.get('port', 8765))
        self.bind = str(data.get('bind', '0.0.0.0'))
        self.passphrase = normalize_pass(data.get('passphrase'))
        if len(self.passphrase) < 8:
            raise SystemExit('passphrase missing or shorter than 8 characters in the config')
        self.host_names = [str(n) for n in data.get('hostNames', [])]
        self.save_dir = (base / data.get('saveDir', str(ROOT / 'work' / 'lan-saves'))).resolve()
        self.games = {}
        for g in data.get('games', []):
            gid = str(g.get('id', ''))
            if not ID_RE.match(gid):
                raise SystemExit(f'bad game id {gid!r} (a-z 0-9 - _ . , up to 32)')
            path = (base / g['path']).resolve()
            if not (path / 'index.html').is_file() or not (path / 'js' / 'rmmz_core.js').is_file():
                raise SystemExit(f'{gid}: not an RPG Maker MZ folder: {path}')
            if self.save_dir == path or path in self.save_dir.parents:
                raise SystemExit(f'{gid}: saveDir must not be inside the game folder')
            self.games[gid] = {'id': gid, 'title': str(g.get('title') or gid), 'path': path}
        key_file = self.path.parent / 'session.key'
        if not key_file.exists():
            key_file.write_text(secrets.token_hex(32), encoding='ascii')
        self.key = bytes.fromhex(key_file.read_text(encoding='ascii').strip())


class Saves:
    """SAVE_DIR/<id>/<name>.rmmzsave, written atomically; the previous version is kept as .bak."""
    lock = threading.Lock()

    def __init__(self, config):
        self.config = config

    def folder(self, gid):
        folder = self.config.save_dir / gid
        if not folder.exists():
            folder.mkdir(parents=True)
            # First start: copy the PC saves once (the game's save/ folder is only read).
            src = self.config.games[gid]['path'] / 'save'
            if src.is_dir():
                for f in sorted(src.glob('*.rmmzsave')):
                    if SAVE_NAME_RE.match(f.stem):
                        shutil.copyfile(f, folder / f.name)
            (folder / '.imported').write_text(time.strftime('%Y-%m-%d %H:%M:%S'), encoding='utf-8')
        return folder

    def names(self, gid):
        return sorted(f.stem for f in self.folder(gid).glob('*.rmmzsave') if SAVE_NAME_RE.match(f.stem))

    def read(self, gid, name):
        f = self.folder(gid) / f'{name}.rmmzsave'
        return f.read_bytes() if f.is_file() else None

    def write(self, gid, name, data):
        folder = self.folder(gid)
        f = folder / f'{name}.rmmzsave'
        with self.lock:
            tmp = folder / f'.{name}.{secrets.token_hex(4)}.tmp'
            tmp.write_bytes(data)
            if f.exists():
                shutil.copyfile(f, folder / f'{name}.rmmzsave.bak')
            os.replace(tmp, f)

    def remove(self, gid, name):
        f = self.folder(gid) / f'{name}.rmmzsave'
        if f.exists():  # kept, renamed: nothing is deleted for good
            os.replace(f, self.folder(gid) / f'{name}.rmmzsave.removed-{int(time.time())}')


# ---------------------------------------------------------------- pages
STYLE = """<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<style>
 body{margin:0;background:#111216;color:#f2f3f5;font:16px/1.5 -apple-system,BlinkMacSystemFont,"Hiragino Sans","Yu Gothic UI",sans-serif;
  padding:max(20px,env(safe-area-inset-top)) max(16px,env(safe-area-inset-right)) 24px max(16px,env(safe-area-inset-left))}
 main{max-width:560px;margin:0 auto} h1{font-size:26px;margin:8px 0 18px} p{color:#9a9ea6;font-size:14px}
 .card{background:#1e2024;border:1px solid #2a2c31;border-radius:16px;padding:14px;margin:0 0 12px;display:flex;align-items:center;gap:12px}
 .card b{flex:1;font-size:17px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
 a.btn,button{background:#3a7bd9;color:#fff;border:0;border-radius:10px;padding:10px 18px;font:inherit;font-weight:600;text-decoration:none}
 input{width:100%;box-sizing:border-box;padding:12px;border-radius:10px;border:1px solid #2a2c31;background:#15171b;color:inherit;font:inherit;margin:6px 0 12px}
 .bad{color:#f28b82} .chip{font-size:12px;color:#c3c6cc;background:#2c2e33;border-radius:7px;padding:2px 8px}
</style>"""


def html_escape(text):
    return (str(text).replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;').replace('"', '&quot;'))


def login_page(error=''):
    return f"""<!DOCTYPE html><html lang="ja"><head><meta charset="utf-8"><title>PCで遊ぶ</title>{STYLE}</head><body><main>
<h1>PCで遊ぶ（同じWi-Fi）</h1>
<form method="post" action="/login"><label for="p">合言葉</label>
<input id="p" name="passphrase" type="password" autocomplete="current-password" autocapitalize="characters" required autofocus>
<button type="submit">ログイン</button></form>
{f'<p class="bad">{html_escape(error)}</p>' if error else ''}
<p>このPCに置いたゲームを、ダウンロードせずに遊びます。セーブはこのPCに保存されます。</p></main></body></html>"""


def list_page(games):
    cards = ''.join(
        f'<div class="card"><b>{html_escape(g["title"])}</b><span class="chip">MZ</span>'
        f'<a class="btn" href="/app/rpgmz.html?lan={urllib.parse.quote(g["id"])}">遊ぶ</a></div>' for g in games)
    return f"""<!DOCTYPE html><html lang="ja"><head><meta charset="utf-8"><title>PCで遊ぶ</title>{STYLE}</head><body><main>
<h1>PCのゲーム</h1>{cards or '<p>設定ファイルにゲームがありません。</p>'}
<p>セーブはこのPCの専用フォルダーに保存されます（ゲームの save フォルダーは変更しません）。</p>
<form method="post" action="/logout"><button type="submit" style="background:#2c2e33">ログアウト</button></form></main></body></html>"""


# ---------------------------------------------------------------- server
class Handler(BaseHTTPRequestHandler):
    server_version = 'lan-play'
    sys_version = ''
    config = None
    saves = None
    failures = {}

    def log_message(self, fmt, *args):
        sys.stderr.write(f'{self.client_address[0]} {fmt % args}\n')

    # -- helpers
    def send(self, status, body=b'', ctype='text/plain; charset=utf-8', headers=None, cache='no-store'):
        if isinstance(body, str):
            body = body.encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', cache)
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Referrer-Policy', 'same-origin')  # 'no-referrer' makes form posts send Origin: null
        self.send_header('X-Frame-Options', 'SAMEORIGIN')
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != 'HEAD':
            self.wfile.write(body)

    def logged_in(self):
        cookie = SimpleCookie(self.headers.get('Cookie') or '')
        return COOKIE in cookie and check_session(self.config.key, cookie[COOKIE].value)

    def gate(self):
        """Network and host checks for every request; False when already answered."""
        if not client_allowed(self.client_address[0]):
            self.send(HTTPStatus.FORBIDDEN, '家のネットワーク（プライベートIP）からのみ接続できます。')
            return False
        if not host_allowed(self.headers.get('Host'), self.config.host_names):
            self.send(HTTPStatus.FORBIDDEN, 'このアドレスでは接続できません。')
            return False
        return True

    def same_origin_write(self):
        origin = self.headers.get('Origin')
        if origin and urllib.parse.urlsplit(origin).netloc.lower() != (self.headers.get('Host') or '').lower():
            return False
        return True

    def read_body(self, limit):
        length = int(self.headers.get('Content-Length') or 0)
        if length < 0 or length > limit:
            return None
        return self.rfile.read(length)

    # -- methods
    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        if not self.gate():
            return
        url = urllib.parse.urlsplit(self.path)
        path = url.path
        if path in ('/', '/index.html'):
            return self.send(200, list_page(self.config.games.values()) if self.logged_in() else login_page(), 'text/html; charset=utf-8')
        if not self.logged_in():
            return self.send(HTTPStatus.UNAUTHORIZED, 'ログインが必要です。')
        if path.startswith('/app/'):
            name = path[len('/app/'):]
            if name not in APP_FILES:
                return self.send(404, 'ありません。')
            return self.send(200, (WEB / name).read_bytes(), TYPES[Path(name).suffix])
        m = re.match(r'^/games/([^/]+)/(.+)$', path)
        if m:
            game = self.config.games.get(m.group(1))
            target = game and safe_game_path(game['path'], m.group(2))
            if not target:
                return self.send(404, 'ありません。')
            data = target.read_bytes()
            if m.group(2).lower() == 'index.html':
                text = data.decode('utf-8', errors='replace')
                shim = SAVE_SHIM % json.dumps(game['id'])
                text = text.replace('</head>', shim + '\n</head>', 1) if '</head>' in text else shim + text
                return self.send(200, text, 'text/html; charset=utf-8')
            ctype = TYPES.get(target.suffix.lower()) or mimetypes.guess_type(target.name)[0] or 'application/octet-stream'
            return self.send(200, data, ctype, cache='private, max-age=3600')
        if path == '/api/games':
            return self.send(200, json.dumps([{'id': g['id'], 'title': g['title']} for g in self.config.games.values()],
                                             ensure_ascii=False), 'application/json; charset=utf-8')
        m = re.match(r'^/api/saves/([^/]+)/([^/]*)$', path)
        if m and m.group(1) in self.config.games:
            gid, name = m.group(1), urllib.parse.unquote(m.group(2))
            if not name:
                return self.send(200, json.dumps(self.saves.names(gid)), 'application/json')
            if not SAVE_NAME_RE.match(name):
                return self.send(400, '不正な名前です。')
            data = self.saves.read(gid, name)
            return self.send(200, data, 'text/plain; charset=utf-8') if data is not None else self.send(404, 'なし')
        return self.send(404, 'ありません。')

    def do_POST(self):
        if not self.gate():
            return
        path = urllib.parse.urlsplit(self.path).path
        if not self.same_origin_write():
            return self.send(403, '別サイトからの要求は拒否しました。')
        if path == '/login':
            body = self.read_body(4096)
            fields = urllib.parse.parse_qs((body or b'').decode('utf-8', errors='replace'))
            given = normalize_pass((fields.get('passphrase') or [''])[0])
            ip = self.client_address[0]
            if not hmac.compare_digest(hashlib.sha256(given.encode()).digest(), hashlib.sha256(self.config.passphrase.encode()).digest()):
                self.failures[ip] = self.failures.get(ip, 0) + 1
                time.sleep(min(5, self.failures[ip]))  # slows down guessing
                return self.send(401, login_page('合言葉が違います。'), 'text/html; charset=utf-8')
            self.failures.pop(ip, None)
            return self.send(303, '', headers={'Location': '/', 'Set-Cookie':
                f'{COOKIE}={make_session(self.config.key)}; Path=/; HttpOnly; SameSite=Lax; Max-Age={SESSION_DAYS * 86400}'})
        if path == '/logout':
            return self.send(303, '', headers={'Location': '/', 'Set-Cookie': f'{COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0'})
        return self.send(405, 'POSTできません。')

    def save_request(self):
        if not self.gate():
            return None
        if not self.logged_in():
            self.send(401, 'ログインが必要です。')
            return None
        if self.headers.get('X-LAN-Play') != '1' or not self.same_origin_write():
            self.send(403, '拒否しました。')
            return None
        m = re.match(r'^/api/saves/([^/]+)/([^/]+)$', urllib.parse.urlsplit(self.path).path)
        name = m and urllib.parse.unquote(m.group(2))
        if not m or m.group(1) not in self.config.games or not SAVE_NAME_RE.match(name):
            self.send(404, 'ありません。')
            return None
        return m.group(1), name

    def do_PUT(self):
        target = self.save_request()
        if not target:
            return
        body = self.read_body(MAX_SAVE)
        if body is None:
            return self.send(413, '大きすぎます。')
        self.saves.write(*target, body)
        self.send(204)

    def do_DELETE(self):
        target = self.save_request()
        if target:
            self.saves.remove(*target)
            self.send(204)


def lan_addresses():
    found = set()
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(('192.168.0.1', 9))  # no packet is sent; picks the LAN interface
        found.add(s.getsockname()[0])
        s.close()
    except OSError:
        pass
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            found.add(info[4][0])
    except OSError:
        pass
    return sorted(a for a in found if client_allowed(a) and not ipaddress.ip_address(a).is_loopback)


def init_config(path):
    path = Path(path)
    if path.exists():
        raise SystemExit(f'{path} exists')
    path.parent.mkdir(parents=True, exist_ok=True)
    words = '-'.join(secrets.token_hex(2).upper() for _ in range(4))
    path.write_text(json.dumps({'port': 8765, 'bind': '0.0.0.0', 'passphrase': words, 'saveDir': '../lan-saves',
                                'hostNames': [], 'games': [{'id': 'game1', 'title': 'ゲームの題名',
                                                            'path': 'D:/Games/RPG Maker MZ game folder'}]},
                               ensure_ascii=False, indent=1) + '\n', encoding='utf-8')
    print(f'wrote {path}: set "games" (and change "passphrase" if you like), then start the server')


def main(argv):
    if len(argv) >= 2 and argv[1] == 'init':
        return init_config(argv[2] if len(argv) > 2 else DEFAULT_CONFIG)
    if len(argv) > 2 or (len(argv) == 2 and argv[1] in ('-h', '--help')):
        raise SystemExit(__doc__)
    config = Config(argv[1] if len(argv) == 2 else DEFAULT_CONFIG)
    Handler.config = config
    Handler.saves = Saves(config)
    server = ThreadingHTTPServer((config.bind, config.port), Handler)
    print(f'PCで遊ぶ: {len(config.games)} games, saves in {config.save_dir}')
    for a in lan_addresses() or ['<this PC\'s LAN IP>']:
        print(f'  open http://{a}:{config.port}/ on the phone (same Wi-Fi)')
    print('  stop with Ctrl+C')
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == '__main__':
    main(sys.argv)
