#!/usr/bin/env python3
"""Play the PC games (RPG Maker MZ and MV) of this PC from a phone on the same Wi-Fi, without downloading.

Python standard library only (plus the openssl command for the certificates, which Git for Windows
includes). Serves, inside the home network:
  /games/<id>/<path>    the browser part of a game (index.html and audio css data effects fonts icon
                        img js movies). Never the NW.js runtime, save/ or logs; nothing outside the
                        game folder (MV: its www folder). index.html gets a small script that keeps
                        saves on this PC (MV: also its audio fallback, gaemboy3ds-rpgmv-shim.js).
  /games/<id>/__lan/saves/[<name>]   saves of the game (list, GET, PUT, DELETE)
  /games/<id>/__lan/vorbisdecoder.js  MZ's Ogg Vorbis decoder for MV games (from an MZ game found)
  /api/games            the list of games (summary: id, title, engine, check)
  /api/games/<id>       everything known about one game (size, files, screen, language, ...)
  /api/scan             the last scan (counts, time);  POST /api/rescan  look for games again
  POST /api/token       passphrase -> token (for the app)
  /                     login (passphrase) and the list of games, for a browser opening this server
  /app/<file>           the play screen of the web app (rpgmz.html and its scripts, read from
                        azahar-web/web), for the page above
Saves are kept on this PC in SAVE_DIR/<id>/ (default work/lan-saves/<id>/), one file per save in
the same format as the game's own save/*.rmmzsave (MV: *.rpgsave). The game's save/ folder is only
read: on the first start of a game its save files are copied into SAVE_DIR/<id>/ once.

Games: "games" lists single games (id chosen in the config: keep it, the saves are kept under it);
"gameRoots" lists parent folders searched for games (scripts/rpgmaker_scan.py: MZ js/rmmz_core.js,
MV www/js/rpg_core.js or js/rpg_core.js, at most "scanDepth" (6) folders deep; copies merged). Their
id is made from the folder's path (12 hex). The list is kept in "scanCache" (default
games-cache.json next to the config), used at once at start, and searched again in the background
at every start and on POST /api/rescan (unchanged games are not read again).

https: with `init-tls` this PC gets its own certificate authority (CA) and a server certificate; the
server then listens with https (the web app on https can only reach https), and serves the CA
certificate (never a key) with plain http on PORT+1 for the phone to install. The CA is limited
with nameConstraints to private IPv4 addresses, localhost and *.local. Without the files the server
runs with http as before. The server certificate is renewed at start when the LAN IP changed or it
expires within 30 days.

The web app (https://3ds-web.pocket-lab.workers.dev, or http://localhost for development) plays the
games in its own page: its Service Worker relays rpgmz-lan/<id>/... to /games/<id>/... with
"Authorization: Bearer <token>" (CORS, preflight answered for the allowed origins only).

Only clients with a private or loopback address are answered (X-Forwarded-For and similar headers
are ignored), the Host header must be an IP address, localhost or a name listed in the config
(against DNS rebinding), and everything but the login needs the session cookie (HttpOnly,
SameSite=Lax) or a token. Writes also need the header X-LAN-Play: 1 (no cross-site form can send it).

Config (JSON, keep it outside git, e.g. work/lan-play/config.json):
  { "port": 8765, "bind": "0.0.0.0", "passphrase": "...", "saveDir": "work/lan-saves",
    "hostNames": ["my-pc.local"], "allowOrigins": [], "tlsDir": "../private/lan-tls",
    "games": [ { "id": "tsuma", "title": "Title", "path": "D:/Games/Some MZ game" } ],
    "gameRoots": ["E:/Games"], "scanDepth": 6 }
  id: 1-32 of a-z 0-9 - _ . Relative paths are relative to the config file's folder.

usage:
  lan-play-server.py [CONFIG]            start (CONFIG defaults to work/lan-play/config.json)
  lan-play-server.py init [CONFIG]       write a config template with a random passphrase
  lan-play-server.py init-tls [CONFIG]   create the CA (once) and the server certificate"""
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
import ssl
import subprocess
import sys
import threading
import time
import urllib.parse
import uuid
from http import HTTPStatus
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import rpgmaker_scan  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
WEB = ROOT / 'azahar-web' / 'web'
DEFAULT_CONFIG = ROOT / 'work' / 'lan-play' / 'config.json'
DEFAULT_TLS_DIR = ROOT / 'work' / 'private' / 'lan-tls'
APP_ORIGINS = ('https://3ds-web.pocket-lab.workers.dev',)
DEV_ORIGIN_RE = re.compile(r'^http://(localhost|127\.0\.0\.1)(:\d{1,5})?$')
COOKIE = 'gb3ds_lan'
SESSION_DAYS = 30
CA_DAYS = 3650
SERVER_DAYS = 397  # iOS accepts at most 825 days for certificates of a CA added by the user
RENEW_DAYS = 30
GAME_DIRS = ('audio', 'css', 'data', 'effects', 'fonts', 'icon', 'img', 'js', 'movies')
# Folders of the game folder never served (saves, the PC runtime, version control); other folders
# are: plugins read folders of their own (dataEx/, live2d/, ...). Files beside index.html are not.
PRIVATE_DIRS = {'save', 'saves', 'www', 'node_modules', 'locales', 'swiftshader', 'pnacl', 'gameupdate',
                '$recycle.bin', 'system volume information'}
# Files beside index.html some games read (game_messages.csv, ...): data and assets only, never the
# runtime (exe, dll, pak), package.json, logs or saves.
TOP_FILE_EXTS = {'.csv', '.json', '.txt', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.ttf', '.otf', '.woff', '.woff2',
                 '.ogg', '.m4a', '.css', '.js'}
TOP_FILE_DENY = {'package.json', 'package-lock.json'}
APP_FILES = ('rpgmz.html', 'gaemboy3ds-rpgmz-page.js', 'gaemboy3ds-rpgmz.js', 'gaemboy3ds-rpgmz-pad.js', 'gaemboy3ds-lan.js')
ID_RE = re.compile(r'^[a-z0-9_.-]{1,32}$')
SAVE_NAME_RE = re.compile(r'^(file(?:0|[1-9]\d{0,2})|global|config)$')
SAVE_EXT = rpgmaker_scan.SAVE_EXT
MV_SHIM = WEB / 'gaemboy3ds-rpgmv-shim.js'
MAX_SAVE = 16 * 1024 * 1024
TYPES = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.ogg': 'audio/ogg',
    '.m4a': 'audio/mp4', '.wasm': 'application/wasm', '.woff': 'font/woff', '.woff2': 'font/woff2',
    '.ttf': 'font/ttf', '.otf': 'font/otf', '.webm': 'video/webm', '.mp4': 'video/mp4', '.txt': 'text/plain; charset=utf-8',
}
NAME_CONSTRAINTS = ('critical, permitted;IP:10.0.0.0/255.0.0.0, permitted;IP:172.16.0.0/255.240.0.0, '
                    'permitted;IP:192.168.0.0/255.255.0.0, permitted;IP:127.0.0.0/255.0.0.0, '
                    'permitted;DNS:localhost, permitted;DNS:.local')

# Patches the game's StorageManager so saves go to this PC instead of the browser. Injected into the
# game's index.html as it is served (the file on disk is not changed). The address is relative to
# the page: /games/<id>/__lan/saves/ here, rpgmz-lan/<id>/__lan/saves/ in the web app (whose
# Service Worker relays it here).
SAVE_SHIM = r"""<script>
(function () {
  var base = new URL('__lan/saves/', location.href).href;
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


def inject(html, script):
    """Puts script at the start of the page's head (before the game's own scripts)."""
    m = re.search(r'<head[^>]*>', html, re.I)
    if m:
        return html[:m.end()] + '\n' + script + html[m.end():]
    return script + html


def game_shim(game):
    """The script index.html gets. MZ: saves on this PC. MV: saves on this PC, a localStorage of its
    own, and the audio fallback (web/gaemboy3ds-rpgmv-shim.js)."""
    if game['engine'] != 'MV':
        return SAVE_SHIM
    audio = game.get('audio')
    if audio is None:
        audio = rpgmaker_scan.audio_kinds(game['content'])
    cfg = {'id': game['id'], 'saves': 'server', 'm4a': int(audio.get('m4a', 0)), 'decoder': '__lan/vorbisdecoder.js'}
    code = MV_SHIM.read_text(encoding='utf-8')
    return f'<script>window.__rpgmv = {json.dumps(cfg)};</script>\n<script>\n{code}\n</script>'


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


def origin_allowed(origin, extra=()):
    """Origins whose pages may use this server (CORS): the web app and local development."""
    return bool(origin) and (origin in APP_ORIGINS or origin in extra or bool(DEV_ORIGIN_RE.match(origin)))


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
    folder_ok = first in GAME_DIRS or (first not in PRIVATE_DIRS and not first.startswith(('.', '_', '$')))
    top_ok = first == 'index.html' or (first not in TOP_FILE_DENY and not first.startswith('.')
                                         and os.path.splitext(first)[1] in TOP_FILE_EXTS)
    if not ((len(parts) == 1 and top_ok) or (len(parts) > 1 and folder_ok)):
        return None
    root = Path(root).resolve()
    target = (root / Path(*parts)).resolve()
    try:
        target.relative_to(root)
    except ValueError:
        return None
    return target if target.is_file() else None


def parse_range(header, size):
    """'bytes=a-b' (one range) -> (start, end) inclusive; None: whole file; False: unsatisfiable."""
    if not header:
        return None
    m = re.match(r'^bytes=(\d*)-(\d*)$', header.strip())
    if not m or (not m.group(1) and not m.group(2)):
        return None
    if m.group(1):
        start = int(m.group(1))
        end = min(int(m.group(2)), size - 1) if m.group(2) else size - 1
    else:
        length = int(m.group(2))
        if not length:
            return False
        start, end = max(0, size - length), size - 1
    return (start, end) if start <= end and start < size else False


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
        self.allow_origins = tuple(str(o).rstrip('/') for o in data.get('allowOrigins', []))
        self.tls_dir = (base / data['tlsDir']).resolve() if data.get('tlsDir') else DEFAULT_TLS_DIR
        self.tls_ips = [str(ipaddress.ip_address(a)) for a in data.get('tlsIps', [])]
        self.save_dir = (base / data.get('saveDir', str(ROOT / 'work' / 'lan-saves'))).resolve()
        self.fixed = {}
        for g in data.get('games', []):
            gid = str(g.get('id', ''))
            if not ID_RE.match(gid):
                raise SystemExit(f'bad game id {gid!r} (a-z 0-9 - _ . , up to 32)')
            path = (base / g['path']).resolve()
            hit = rpgmaker_scan.detect(path)
            if not hit:
                raise SystemExit(f'{gid}: not an RPG Maker MZ / MV folder: {path}')
            if self.save_dir == path or path in self.save_dir.parents:
                raise SystemExit(f'{gid}: saveDir must not be inside the game folder')
            self.fixed[gid] = {'id': gid, 'title': str(g.get('title') or gid), 'path': path, 'engine': hit[0],
                               'content': hit[1], 'fixed': True}
        self.game_roots = [(base / r).resolve() for r in data.get('gameRoots', [])]
        for r in self.game_roots:
            if self.save_dir == r or r in self.save_dir.parents:
                raise SystemExit(f'saveDir must not be inside a folder of gameRoots: {r}')
        self.scan_depth = max(1, min(12, int(data.get('scanDepth', rpgmaker_scan.MAX_DEPTH))))
        self.scan_cache = (base / data.get('scanCache', 'games-cache.json')).resolve()
        self.vorbis_decoder = (base / data['vorbisDecoder']).resolve() if data.get('vorbisDecoder') else None
        self.meta_file = (base / data.get('metaFile', 'library-meta.json')).resolve()
        self.smoke_file = (base / data.get('smokeFile', 'smoke-results.json')).resolve()
        self.auto_rescan = bool(data.get('autoRescan', True))
        self.record_play = bool(data.get('recordPlay', True))
        key_file = self.path.parent / 'session.key'
        if not key_file.exists():
            key_file.write_text(secrets.token_hex(32), encoding='ascii')
        self.key = bytes.fromhex(key_file.read_text(encoding='ascii').strip())
        self.meta = Meta(self.meta_file)
        self.smoke = Smoke(self.smoke_file)
        self.library = Library(self)


class Library:
    """The games: those of "games" (fixed ids) and those found below "gameRoots" (cached list)."""

    def __init__(self, config):
        self.config = config
        self.lock = threading.Lock()
        self.scanning = False
        self.scan = {'games': [], 'stats': {}}
        if config.game_roots and config.scan_cache.is_file():
            try:
                self.scan = json.loads(config.scan_cache.read_text(encoding='utf-8'))
            except ValueError:
                pass
        self.games = self._merge(self.scan)
        config.meta.note_added(sorted(self.games))

    def _merge(self, scan):
        games = dict(self.config.fixed)
        fixed_paths = {os.path.normcase(str(g['path'])): g['id'] for g in games.values()}
        roots = {os.path.normcase(str(r)) for r in self.config.game_roots}
        for g in scan.get('games', []):
            paths = [g['path'], *g.get('copies', [])]
            fixed = next((fixed_paths[k] for k in (os.path.normcase(str(Path(p).resolve())) for p in paths) if k in fixed_paths), None)
            if fixed:
                # a game of "games": its own id, title and folder (and so its saves) win; the rest is the scan's
                f = games[fixed]
                games[fixed] = {**g, 'id': f['id'], 'title': f['title'], 'path': f['path'], 'content': f['content'],
                                'engine': f['engine'], 'fixed': True}
                continue
            if os.path.normcase(str(Path(g['parent']).resolve())) not in roots:
                continue  # a parent folder no longer in the config
            if not ID_RE.match(g['id']) or g['id'] in games:
                continue
            games[g['id']] = {**g, 'path': Path(g['path']), 'content': Path(g['content'])}
        return games

    def get(self, gid):
        return self.games.get(gid)

    def entry(self, g):
        """One game of /api/library: the summary, its automatic tags and what the user keeps."""
        return {'id': g['id'], 'title': g['title'], 'engine': g['engine'], 'check': bool(g.get('check')),
                'auto': rpgmaker_scan.auto_tags(g, self.config.smoke.get(g['id']), self.config.game_roots),
                **self.config.meta.view(g['id'])}

    def library(self):
        meta = self.config.meta.data
        return {'games': [self.entry(g) for g in sorted(self.games.values(), key=lambda g: g['title'])],
                'tags': [dict(t) for t in meta['tags']], 'filters': [dict(f) for f in meta['filters']],
                'groups': list(rpgmaker_scan.TAG_GROUPS), 'scannedAt': self.scan.get('stats', {}).get('scannedAt', '')}

    def summary(self):
        """The list for the app: short, so that hundreds of games stay small."""
        return [{'id': g['id'], 'title': g['title'], 'engine': g['engine'], 'check': bool(g.get('check'))}
                for g in sorted(self.games.values(), key=lambda g: (not g.get('fixed'), g['title']))]

    def detail(self, gid):
        g = self.games.get(gid)
        if not g:
            return None
        out = {k: (v.as_posix() if isinstance(v, Path) else v) for k, v in g.items() if k not in ('stamp', 'fingerprint')}
        out['fixed'] = bool(g.get('fixed'))
        return out

    def status(self):
        return {**self.scan.get('stats', {}), 'scanning': self.scanning,
                'roots': [r.as_posix() for r in self.config.game_roots], 'games': len(self.games)}

    def rescan(self):
        """Looks for games again (blocking). False when a scan is running already or there is nothing to scan."""
        with self.lock:
            if self.scanning or not self.config.game_roots:
                return False
            self.scanning = True
        try:
            scan = rpgmaker_scan.scan(self.config.game_roots, self.config.scan_depth, cache=self.scan)
            self.scan = scan
            self.games = self._merge(scan)
            self.config.meta.note_added(sorted(self.games))
            self.config.scan_cache.parent.mkdir(parents=True, exist_ok=True)
            tmp = self.config.scan_cache.with_name(self.config.scan_cache.name + '.tmp')
            tmp.write_text(json.dumps(scan, ensure_ascii=False), encoding='utf-8')
            os.replace(tmp, self.config.scan_cache)
            return True
        finally:
            self.scanning = False

    def rescan_later(self):
        if not self.config.game_roots or self.scanning or not self.config.auto_rescan:
            return False
        threading.Thread(target=self.rescan, daemon=True).start()
        return True

    def decoder(self):
        """MZ's Ogg Vorbis decoder (js/libs/vorbisdecoder.js) for MV games: from the config, else an MZ game."""
        if self.config.vorbis_decoder and self.config.vorbis_decoder.is_file():
            return self.config.vorbis_decoder
        for g in self.games.values():
            if g['engine'] == 'MZ':
                f = Path(g['content']) / 'js' / 'libs' / 'vorbisdecoder.js'
                if f.is_file():
                    return f
        return None


STATES = ('未プレイ', 'プレイ中', 'クリア')
TAG_NAME_MAX = 30
MAX_TAGS = 200
MAX_FILTERS = 50
FILTER_KEY_RE = re.compile(r'^(?:(?:engine|run|lang|screen|size|place|source|state):[^:]{1,40}|fav|user:u\d{1,6})$')
SORTS = ('played', 'added', 'title')


class Meta:
    """What the user keeps about the games (work/lan-play/library-meta.json, outside git):
    {"version": 1, "tags": [{"id": "u1", "name": "RPG"}], "nextTag": 2,
     "games": {"<id>": {"state": "プレイ中", "stateBy": "auto" | "user", "fav": true, "tags": ["u1"],
                        "added": <unix s>, "played": <unix s>}},
     "filters": [{"id": "f1", "name": "...", "keys": ["engine:MV", "user:u1"], "q": "", "sort": "played"}]}
    Written whole to a temporary file and then renamed over the old one (a failed write leaves the
    old file); the version before is kept as library-meta.json.bak."""

    def __init__(self, path):
        self.path = Path(path)
        self.lock = threading.Lock()
        self.data = self._read()

    def _read(self):
        for f in (self.path, self.path.with_name(self.path.name + '.bak')):
            try:
                data = json.loads(f.read_text(encoding='utf-8'))
                if isinstance(data, dict) and isinstance(data.get('games'), dict):
                    data.setdefault('tags', [])
                    data.setdefault('filters', [])
                    data.setdefault('nextTag', 1 + max([int(t['id'][1:]) for t in data['tags']] or [0]))
                    return data
            except (OSError, ValueError, KeyError, TypeError):
                continue
        return {'version': 1, 'tags': [], 'nextTag': 1, 'games': {}, 'filters': []}

    def _write(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_name(f'.{self.path.name}.{secrets.token_hex(4)}.tmp')
        with open(tmp, 'w', encoding='utf-8') as f:
            f.write(json.dumps(self.data, ensure_ascii=False, indent=1))
            f.flush()
            os.fsync(f.fileno())
        try:
            if self.path.exists():
                shutil.copyfile(self.path, self.path.with_name(self.path.name + '.bak'))
            os.replace(tmp, self.path)
        except OSError:
            tmp.unlink(missing_ok=True)
            raise

    def game(self, gid):
        return self.data['games'].get(gid, {})

    def tag_ids(self):
        return {t['id'] for t in self.data['tags']}

    def view(self, gid):
        """state (未プレイ until first played), fav, tags, added, played of one game."""
        g = self.game(gid)
        state = g.get('state') if g.get('state') in STATES else ('プレイ中' if g.get('played') else '未プレイ')
        tags = self.tag_ids()
        return {'state': state, 'fav': bool(g.get('fav')), 'tags': [t for t in g.get('tags', []) if t in tags],
                'added': g.get('added', 0), 'played': g.get('played', 0)}

    def note_added(self, ids, now=None):
        """Remembers when a game was first seen ("追加した順")."""
        now = int(now or time.time())
        with self.lock:
            new = [i for i in ids if not self.game(i).get('added')]
            for i in new:
                self.data['games'].setdefault(i, {})['added'] = now
            if new:
                self._write()
        return len(new)

    def played(self, gid, now=None):
        """A game was started: the time, and プレイ中 unless the user chose a state."""
        with self.lock:
            g = self.data['games'].setdefault(gid, {})
            g['played'] = int(now or time.time())
            if g.get('stateBy') != 'user':
                g['state'], g['stateBy'] = 'プレイ中', 'auto'
            self._write()

    def apply(self, op, known):
        """One change from the app; raises ValueError for a bad request. known(id) -> bool."""
        if not isinstance(op, dict):
            raise ValueError('bad request')
        kind = op.get('op')
        ids = op.get('ids', [])
        if kind in ('state', 'fav', 'tag'):
            if not isinstance(ids, list) or not 1 <= len(ids) <= 1000 or not all(isinstance(i, str) and known(i) for i in ids):
                raise ValueError('unknown game')
        with self.lock:
            games, tags = self.data['games'], self.data['tags']
            result = None
            if kind == 'state':
                if op.get('state') not in STATES:
                    raise ValueError('bad state')
                for i in ids:
                    games.setdefault(i, {}).update(state=op['state'], stateBy='user')
            elif kind == 'fav':
                for i in ids:
                    games.setdefault(i, {})['fav'] = bool(op.get('on'))
            elif kind == 'tag':
                tag = op.get('tag')
                if tag not in self.tag_ids():
                    raise ValueError('unknown tag')
                for i in ids:
                    own = games.setdefault(i, {}).setdefault('tags', [])
                    if op.get('on') and tag not in own:
                        own.append(tag)
                    elif not op.get('on') and tag in own:
                        own.remove(tag)
            elif kind == 'createTag':
                name = self._name(op.get('name'))
                same = next((t for t in tags if t['name'] == name), None)
                if same:
                    result = same
                else:
                    if len(tags) >= MAX_TAGS:
                        raise ValueError('too many tags')
                    result = {'id': f'u{self.data["nextTag"]}', 'name': name}
                    self.data['nextTag'] += 1
                    tags.append(result)
            elif kind == 'renameTag':
                t = next((t for t in tags if t['id'] == op.get('tag')), None)
                if not t:
                    raise ValueError('unknown tag')
                name = self._name(op.get('name'))
                if any(o['name'] == name and o is not t for o in tags):
                    raise ValueError('same name')
                t['name'] = name
            elif kind == 'deleteTag':
                tag = op.get('tag')
                if tag not in self.tag_ids():
                    raise ValueError('unknown tag')
                tags[:] = [t for t in tags if t['id'] != tag]
                for g in games.values():
                    if tag in g.get('tags', []):
                        g['tags'].remove(tag)
                for f in self.data['filters']:
                    f['keys'] = [k for k in f['keys'] if k != f'user:{tag}']
            elif kind == 'saveFilter':
                name = self._name(op.get('name'))
                keys = op.get('keys', [])
                if not isinstance(keys, list) or len(keys) > 40 or not all(isinstance(k, str) and FILTER_KEY_RE.match(k) for k in keys):
                    raise ValueError('bad filter')
                q = str(op.get('q') or '')[:80]
                sort = op.get('sort') if op.get('sort') in SORTS else 'played'
                filters = self.data['filters']
                old = next((f for f in filters if f['name'] == name), None)
                if old:
                    old.update(keys=keys, q=q, sort=sort)
                    result = old
                else:
                    if len(filters) >= MAX_FILTERS:
                        raise ValueError('too many filters')
                    n = 1 + max([int(f['id'][1:]) for f in filters] or [0])
                    result = {'id': f'f{n}', 'name': name, 'keys': keys, 'q': q, 'sort': sort}
                    filters.append(result)
            elif kind == 'deleteFilter':
                self.data['filters'] = [f for f in self.data['filters'] if f['id'] != op.get('id')]
            else:
                raise ValueError('unknown op')
            self._write()
            return result

    @staticmethod
    def _name(name):
        name = ' '.join(str(name or '').split())
        if not 1 <= len(name) <= TAG_NAME_MAX:
            raise ValueError('bad name')
        return name


class Smoke:
    """Results of the launch test (scripts/lan-play-smoke.mjs), read again when the file changes:
    {"version": 1, "results": {"<id>": {"status": "ok" | "check" | "fail", "reason": "...", "scene": "...", "at": ...}}}"""

    def __init__(self, path):
        self.path = Path(path)
        self.stamp = None
        self.results = {}

    def get(self, gid):
        try:
            stamp = self.path.stat().st_mtime_ns
        except OSError:
            stamp = None
        if stamp != self.stamp:
            self.stamp = stamp
            try:
                self.results = json.loads(self.path.read_text(encoding='utf-8')).get('results', {}) if stamp else {}
            except (OSError, ValueError, AttributeError):
                self.results = {}
        return self.results.get(gid)


class Saves:
    """SAVE_DIR/<id>/<name>.rmmzsave (MV: .rpgsave), written atomically; the previous version is kept as .bak."""
    lock = threading.Lock()

    def __init__(self, config):
        self.config = config

    def ext(self, gid):
        return SAVE_EXT[self.config.library.get(gid)['engine']]

    def folder(self, gid):
        folder = self.config.save_dir / gid
        with self.lock:
            if not folder.exists():
                folder.mkdir(parents=True)
                # First start: copy the PC saves once (the game's save/ folder is only read).
                game, ext = self.config.library.get(gid), self.ext(gid)
                for src in rpgmaker_scan.save_dirs(game['path'], game['content']):
                    for f in sorted(src.glob(f'*{ext}')):
                        if SAVE_NAME_RE.match(f.stem) and not (folder / f.name).exists():
                            shutil.copyfile(f, folder / f.name)
                (folder / '.imported').write_text(time.strftime('%Y-%m-%d %H:%M:%S'), encoding='utf-8')
        return folder

    def names(self, gid):
        return sorted(f.stem for f in self.folder(gid).glob(f'*{self.ext(gid)}') if SAVE_NAME_RE.match(f.stem))

    def read(self, gid, name):
        f = self.folder(gid) / f'{name}{self.ext(gid)}'
        return f.read_bytes() if f.is_file() else None

    def write(self, gid, name, data):
        folder, ext = self.folder(gid), self.ext(gid)
        f = folder / f'{name}{ext}'
        with self.lock:
            tmp = folder / f'.{name}.{secrets.token_hex(4)}.tmp'
            tmp.write_bytes(data)
            if f.exists():
                shutil.copyfile(f, folder / f'{name}{ext}.bak')
            os.replace(tmp, f)

    def remove(self, gid, name):
        folder, ext = self.folder(gid), self.ext(gid)
        f = folder / f'{name}{ext}'
        with self.lock:
            if f.exists():  # kept, renamed: nothing is deleted for good
                os.replace(f, folder / f'{name}{ext}.removed-{int(time.time())}')


# ---------------------------------------------------------------- certificates (openssl)
def find_openssl():
    candidates = [shutil.which('openssl')]
    for var in ('ProgramW6432', 'ProgramFiles', 'ProgramFiles(x86)'):
        for sub in ('mingw64/bin', 'ucrt64/bin', 'usr/bin'):
            candidates.append(str(Path(os.environ.get(var) or 'C:/nonexistent') / 'Git' / sub / 'openssl.exe'))
    for sub in ('mingw64/bin', 'usr/bin'):
        candidates.append(str(Path(os.environ.get('LOCALAPPDATA') or 'C:/nonexistent') / 'Programs' / 'Git' / sub / 'openssl.exe'))
    for c in candidates:
        if c and Path(c).is_file():
            return c
    raise SystemExit('openssl not found: install Git for Windows (it includes openssl) or put openssl on PATH')


class Tls:
    """CA and server certificate files in config.tls_dir (keys stay there, never served)."""

    def __init__(self, config):
        self.dir = config.tls_dir
        self.config = config
        self.ca_key, self.ca_crt = self.dir / 'ca.key', self.dir / 'ca.crt'
        self.key, self.crt, self.meta = self.dir / 'server.key', self.dir / 'server.crt', self.dir / 'server.json'

    def has_ca(self):
        return self.ca_key.is_file() and self.ca_crt.is_file()

    def _run(self, *args):
        cnf = self.dir / 'openssl-lan.cnf'
        cnf.write_text('[req]\ndistinguished_name = dn\nprompt = no\n[dn]\nCN = lan-play\n'
                       '[v3_ca]\nbasicConstraints = critical, CA:TRUE, pathlen:0\nkeyUsage = critical, keyCertSign, cRLSign\n'
                       f'subjectKeyIdentifier = hash\nnameConstraints = {NAME_CONSTRAINTS}\n', encoding='ascii')
        env = {**os.environ, 'OPENSSL_CONF': str(cnf), 'MSYS_NO_PATHCONV': '1'}
        r = subprocess.run([find_openssl(), *map(str, args)], capture_output=True, text=True, env=env)
        if r.returncode:
            raise SystemExit(f'openssl {args[0]} failed: {r.stderr.strip()[-400:]}')
        return r.stdout

    def create_ca(self):
        if self.has_ca():
            return False
        self.dir.mkdir(parents=True, exist_ok=True)
        self._run('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-days', CA_DAYS, '-keyout', self.ca_key,
                  '-out', self.ca_crt, '-subj', '/CN=GAEMBOY LAN Play CA (this PC only)', '-config', self.dir / 'openssl-lan.cnf',
                  '-extensions', 'v3_ca')
        return True

    def issue(self, ips, dns, crt, key, days=SERVER_DAYS):
        """Server certificate for these SAN entries, signed by the CA (used by tests for bad names too)."""
        csr = self.dir / f'.{secrets.token_hex(4)}.csr'
        ext = self.dir / f'.{secrets.token_hex(4)}.ext'
        san = ', '.join([f'IP:{a}' for a in ips] + [f'DNS:{n}' for n in dns])
        ext.write_text('[v3_server]\nbasicConstraints = critical, CA:FALSE\nkeyUsage = critical, digitalSignature, keyEncipherment\n'
                       'extendedKeyUsage = serverAuth\nsubjectKeyIdentifier = hash\nauthorityKeyIdentifier = keyid\n'
                       f'subjectAltName = {san}\n', encoding='ascii')
        tmp_key, tmp_crt = Path(f'{key}.tmp'), Path(f'{crt}.tmp')
        try:
            self._run('req', '-new', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-keyout', tmp_key, '-out', csr,
                      '-subj', '/CN=GAEMBOY LAN Play server', '-config', self.dir / 'openssl-lan.cnf')
            self._run('x509', '-req', '-in', csr, '-CA', self.ca_crt, '-CAkey', self.ca_key, '-set_serial',
                      f'0x{secrets.token_hex(16)}', '-days', days, '-sha256', '-extfile', ext, '-extensions', 'v3_server',
                      '-out', tmp_crt)
            os.replace(tmp_key, key)
            os.replace(tmp_crt, crt)
        finally:
            for f in (csr, ext, tmp_key, tmp_crt):
                f.unlink(missing_ok=True)

    def wanted(self):
        ips = sorted(set(lan_addresses() + ['127.0.0.1'] + self.config.tls_ips), key=ipaddress.ip_address)
        dns = ['localhost'] + sorted(n.lower() for n in self.config.host_names if n.lower().endswith('.local'))
        return ips, dns

    def ensure_server(self):
        """Issues the server certificate when missing, for other addresses or expiring soon."""
        ips, dns = self.wanted()
        try:
            meta = json.loads(self.meta.read_text(encoding='utf-8'))
            if (self.key.is_file() and self.crt.is_file() and set(ips) <= set(meta['ips']) and set(dns) <= set(meta['dns'])
                    and meta['notAfter'] - time.time() > RENEW_DAYS * 86400 and meta.get('ca') == self.ca_fingerprint()):
                return False
        except (OSError, ValueError, KeyError):
            pass
        self.issue(ips, dns, self.crt, self.key)
        self.meta.write_text(json.dumps({'ips': ips, 'dns': dns, 'notAfter': int(time.time() + SERVER_DAYS * 86400),
                                         'ca': self.ca_fingerprint()}), encoding='utf-8')
        return True

    def ca_der(self):
        return ssl.PEM_cert_to_DER_cert(self.ca_crt.read_text(encoding='ascii'))

    def ca_fingerprint(self):
        return hashlib.sha256(self.ca_der()).hexdigest()

    def context(self):
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.minimum_version = ssl.TLSVersion.TLSv1_2
        ctx.load_cert_chain(self.crt, self.key)
        return ctx

    def mobileconfig(self):
        """An (unsigned) iOS profile holding the CA certificate only."""
        fp = self.ca_fingerprint()
        u1 = str(uuid.uuid5(uuid.NAMESPACE_URL, f'gaemboy-lan-ca:{fp}')).upper()
        u2 = str(uuid.uuid5(uuid.NAMESPACE_URL, f'gaemboy-lan-profile:{fp}')).upper()
        der = base64.b64encode(self.ca_der()).decode()
        return f"""<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>PayloadContent</key><array><dict>
<key>PayloadCertificateFileName</key><string>gaemboy-lan-ca.cer</string>
<key>PayloadContent</key><data>{der}</data>
<key>PayloadDescription</key><string>PCで遊ぶ（同じWi-Fi）のサーバーを確認するための証明書です。家のネットワークのアドレスだけに使えます。</string>
<key>PayloadDisplayName</key><string>GAEMBOY LAN Play CA</string>
<key>PayloadIdentifier</key><string>local.gaemboy.lanplay.ca.{u1}</string>
<key>PayloadType</key><string>com.apple.security.root</string>
<key>PayloadUUID</key><string>{u1}</string>
<key>PayloadVersion</key><integer>1</integer>
</dict></array>
<key>PayloadDisplayName</key><string>GAEMBOY PCで遊ぶ（証明書）</string>
<key>PayloadIdentifier</key><string>local.gaemboy.lanplay.{u2}</string>
<key>PayloadRemovalDisallowed</key><false/>
<key>PayloadType</key><string>Configuration</string>
<key>PayloadUUID</key><string>{u2}</string>
<key>PayloadVersion</key><integer>1</integer>
</dict></plist>
"""


# ---------------------------------------------------------------- pages
STYLE = """<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<style>
 body{margin:0;background:#111216;color:#f2f3f5;font:16px/1.5 -apple-system,BlinkMacSystemFont,"Hiragino Sans","Yu Gothic UI",sans-serif;
  padding:max(20px,env(safe-area-inset-top)) max(16px,env(safe-area-inset-right)) 24px max(16px,env(safe-area-inset-left))}
 main{max-width:560px;margin:0 auto} h1{font-size:26px;margin:8px 0 18px} p,li{color:#9a9ea6;font-size:14px}
 .card{background:#1e2024;border:1px solid #2a2c31;border-radius:16px;padding:14px;margin:0 0 12px;display:flex;align-items:center;gap:12px}
 .card b{flex:1;font-size:17px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
 a.btn,button{background:#3a7bd9;color:#fff;border:0;border-radius:10px;padding:10px 18px;font:inherit;font-weight:600;text-decoration:none;display:inline-block}
 input{width:100%;box-sizing:border-box;padding:12px;border-radius:10px;border:1px solid #2a2c31;background:#15171b;color:inherit;font:inherit;margin:6px 0 12px}
 .bad{color:#f28b82} .chip{font-size:12px;color:#c3c6cc;background:#2c2e33;border-radius:7px;padding:2px 8px} code{color:#e8eaed}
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
        f'<div class="card"><b>{html_escape(g["title"])}</b><span class="chip">{html_escape(g["engine"])}</span>'
        + ('<span class="chip">要確認</span>' if g.get('check') else '')
        + f'<a class="btn" href="/app/rpgmz.html?lan={urllib.parse.quote(g["id"])}">遊ぶ</a></div>' for g in games)
    return f"""<!DOCTYPE html><html lang="ja"><head><meta charset="utf-8"><title>PCで遊ぶ</title>{STYLE}</head><body><main>
<h1>PCのゲーム</h1>{cards or '<p>設定ファイルにゲームがありません。</p>'}
<p>セーブはこのPCの専用フォルダーに保存されます（ゲームの save フォルダーは変更しません）。</p>
<form method="post" action="/logout"><button type="submit" style="background:#2c2e33">ログアウト</button></form></main></body></html>"""


def ca_page(port):
    return f"""<!DOCTYPE html><html lang="ja"><head><meta charset="utf-8"><title>証明書（PCで遊ぶ）</title>{STYLE}</head><body><main>
<h1>iPhoneに証明書を入れる</h1>
<p>アプリの中でPCのゲームを遊ぶには、このPC専用の証明書をiPhoneに入れて信頼します（最初の1回だけ）。</p>
<p><a class="btn" href="/ca.mobileconfig">証明書をダウンロード</a></p>
<ol><li>「このWebサイトは構成プロファイルをダウンロードしようとしています」で「許可」。</li>
<li>設定 → 一般 → VPNとデバイス管理 →「GAEMBOY PCで遊ぶ（証明書）」→ インストール。</li>
<li>設定 → 一般 → 情報 → 証明書信頼設定 →「GAEMBOY LAN Play CA」をオンにする。</li></ol>
<p>この証明書は家のネットワークのアドレス（192.168.x.x など）と localhost・.local にだけ使えるように制限しています。
ゲームのサーバーは <code>https://（このPCのアドレス）:{port}/</code> です。</p>
<p>.cer の形が必要なときは <a href="/ca.crt">こちら</a>。</p></main></body></html>"""


# ---------------------------------------------------------------- server
class Handler(BaseHTTPRequestHandler):
    server_version = 'lan-play'
    sys_version = ''
    protocol_version = 'HTTP/1.1'
    timeout = 60
    config = None
    saves = None
    failures = {}
    cors = None

    def log_message(self, fmt, *args):
        sys.stderr.write(f'{self.client_address[0]} {fmt % args}\n')

    # -- helpers
    def send(self, status, body=b'', ctype='text/plain; charset=utf-8', headers=None, cache='no-store'):
        if isinstance(body, str):
            body = body.encode('utf-8')
        if int(status) >= 400:
            self.close_connection = True  # an unread request body must not become the next request
        self.send_response(status)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', cache)
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Referrer-Policy', 'same-origin')  # 'no-referrer' makes form posts send Origin: null
        self.send_header('X-Frame-Options', 'SAMEORIGIN')
        self.send_header('Cross-Origin-Resource-Policy', 'cross-origin')
        self.send_header('Vary', 'Origin')
        if self.cors:
            self.send_header('Access-Control-Allow-Origin', self.cors)
            self.send_header('Access-Control-Expose-Headers', 'Content-Range, Accept-Ranges, Content-Length')
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        if self.close_connection:
            self.send_header('Connection', 'close')
        self.end_headers()
        if self.command != 'HEAD':
            self.wfile.write(body)

    def logged_in(self):
        auth = self.headers.get('Authorization') or ''
        if auth.startswith('Bearer '):
            return check_session(self.config.key, auth[len('Bearer '):].strip())
        cookie = SimpleCookie(self.headers.get('Cookie') or '')
        return COOKIE in cookie and check_session(self.config.key, cookie[COOKIE].value)

    def gate(self):
        """Network and host checks for every request; False when already answered."""
        origin = (self.headers.get('Origin') or '').rstrip('/')
        self.cors = origin if origin_allowed(origin, self.config.allow_origins) else None
        if not client_allowed(self.client_address[0]):
            self.send(HTTPStatus.FORBIDDEN, '家のネットワーク（プライベートIP）からのみ接続できます。')
            return False
        if not host_allowed(self.headers.get('Host'), self.config.host_names):
            self.send(HTTPStatus.FORBIDDEN, 'このアドレスでは接続できません。')
            return False
        return True

    def same_origin(self):
        origin = self.headers.get('Origin')
        return not origin or urllib.parse.urlsplit(origin).netloc.lower() == (self.headers.get('Host') or '').lower()

    def read_body(self, limit):
        length = int(self.headers.get('Content-Length') or 0)
        if length < 0 or length > limit:
            return None
        return self.rfile.read(length)

    def json(self, status, data):
        return self.send(status, json.dumps(data, ensure_ascii=False), 'application/json; charset=utf-8')

    def check_pass(self, given):
        ip = self.client_address[0]
        if hmac.compare_digest(hashlib.sha256(normalize_pass(given).encode()).digest(),
                               hashlib.sha256(self.config.passphrase.encode()).digest()):
            self.failures.pop(ip, None)
            return True
        self.failures[ip] = self.failures.get(ip, 0) + 1
        time.sleep(min(5, self.failures[ip]))  # slows down guessing
        return False

    def send_file(self, target):
        size = target.stat().st_size
        ctype = TYPES.get(target.suffix.lower()) or mimetypes.guess_type(target.name)[0] or 'application/octet-stream'
        span = parse_range(self.headers.get('Range'), size)
        if span is False:
            return self.send(416, '', headers={'Content-Range': f'bytes */{size}'})
        with open(target, 'rb') as f:
            if span:
                f.seek(span[0])
                data = f.read(span[1] - span[0] + 1)
                return self.send(206, data, ctype, cache='private, max-age=3600',
                                 headers={'Content-Range': f'bytes {span[0]}-{span[1]}/{size}', 'Accept-Ranges': 'bytes'})
            return self.send(200, f.read(), ctype, cache='private, max-age=3600', headers={'Accept-Ranges': 'bytes'})

    def save_target(self, path):
        """(game id, save name or '') for /games/<id>/__lan/saves/[<name>], else None."""
        m = re.match(r'^/games/([^/]+)/__lan/saves/([^/]*)$', path)
        if not m or not self.config.library.get(m.group(1)):
            return None
        name = urllib.parse.unquote(m.group(2))
        return (m.group(1), name) if name == '' or SAVE_NAME_RE.match(name) else (m.group(1), None)

    def write_allowed(self):
        return self.headers.get('X-LAN-Play') == '1' and (self.same_origin() or bool(self.cors))

    # -- methods
    def do_OPTIONS(self):
        """CORS preflight, for the web app's pages and Service Worker only."""
        if not self.gate():
            return
        if not self.cors:
            return self.send(403, '許可されていないサイトです。')
        headers = {'Access-Control-Allow-Methods': 'GET, HEAD, PUT, DELETE, POST',
                   'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-LAN-Play, Range',
                   'Access-Control-Max-Age': '600'}
        if self.headers.get('Access-Control-Request-Private-Network') == 'true':
            headers['Access-Control-Allow-Private-Network'] = 'true'
        return self.send(204, '', headers=headers)

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        if not self.gate():
            return
        path = urllib.parse.urlsplit(self.path).path
        if path in ('/', '/index.html'):
            return self.send(200, list_page(self.config.library.summary()) if self.logged_in() else login_page(), 'text/html; charset=utf-8')
        if not self.logged_in():
            return self.send(HTTPStatus.UNAUTHORIZED, 'ログインが必要です。')
        if path.startswith('/app/'):
            name = path[len('/app/'):]
            if name not in APP_FILES:
                return self.send(404, 'ありません。')
            return self.send(200, (WEB / name).read_bytes(), TYPES[Path(name).suffix])
        save = self.save_target(path)
        if save:
            gid, name = save
            if name == '':
                return self.json(200, self.saves.names(gid))
            if name is None:
                return self.send(400, '不正な名前です。')
            data = self.saves.read(gid, name)
            return self.send(200, data, 'text/plain; charset=utf-8') if data is not None else self.send(404, 'なし')
        m = re.match(r'^/games/([^/]+)/(.+)$', path)
        if m:
            game = self.config.library.get(m.group(1))
            if game and m.group(2) == '__lan/vorbisdecoder.js':
                decoder = self.config.library.decoder()
                return self.send_file(decoder) if decoder else self.send(404, 'ありません。')
            target = game and safe_game_path(game['content'], m.group(2))
            if not target:
                return self.send(404, 'ありません。')
            if m.group(2).lower() == 'index.html':
                if self.config.record_play and self.command == 'GET':
                    self.config.meta.played(game['id'])  # 最近遊んだ順, and プレイ中 the first time
                text = target.read_text(encoding='utf-8', errors='replace')
                return self.send(200, inject(text, game_shim(game)), 'text/html; charset=utf-8')
            return self.send_file(target)
        if path == '/api/games':
            return self.json(200, self.config.library.summary())
        if path.startswith('/api/games/'):
            detail = self.config.library.detail(urllib.parse.unquote(path[len('/api/games/'):]))
            return self.json(200, detail) if detail else self.send(404, 'ありません。')
        if path == '/api/scan':
            return self.json(200, self.config.library.status())
        if path == '/api/library':
            return self.json(200, self.config.library.library())
        return self.send(404, 'ありません。')

    def do_POST(self):
        if not self.gate():
            return
        path = urllib.parse.urlsplit(self.path).path
        if path == '/api/token':
            # The web app: passphrase -> token, sent back as "Authorization: Bearer". The passphrase
            # itself is not kept by the app.
            if not (self.cors or self.same_origin()):
                return self.send(403, '別サイトからの要求は拒否しました。')
            try:
                given = json.loads((self.read_body(4096) or b'{}').decode('utf-8')).get('passphrase', '')
            except (ValueError, AttributeError):
                return self.send(400, '不正な要求です。')
            if not self.check_pass(given):
                return self.json(401, {'error': '合言葉が違います。'})
            token = make_session(self.config.key)
            return self.json(200, {'token': token, 'expires': int(token.split('.')[1])})
        if path == '/api/meta':
            # tags, states and saved filters of the user (library-meta.json): like saves, a write
            if not self.logged_in():
                return self.send(401, 'ログインが必要です。')
            if not self.write_allowed():
                return self.send(403, '拒否しました。')
            try:
                op = json.loads((self.read_body(65536) or b'{}').decode('utf-8'))
                result = self.config.meta.apply(op, lambda i: self.config.library.get(i) is not None)
            except (ValueError, UnicodeDecodeError) as e:
                return self.json(400, {'error': str(e)})
            return self.json(200, {**self.config.library.library(), 'result': result})
        if path == '/api/rescan':
            if not self.logged_in():
                return self.send(401, 'ログインが必要です。')
            if not self.write_allowed():
                return self.send(403, '拒否しました。')
            started = self.config.library.rescan_later()
            return self.json(202 if started else 200, {**self.config.library.status(), 'started': started})
        if not self.same_origin():
            return self.send(403, '別サイトからの要求は拒否しました。')
        if path == '/login':
            body = self.read_body(4096)
            fields = urllib.parse.parse_qs((body or b'').decode('utf-8', errors='replace'))
            if not self.check_pass((fields.get('passphrase') or [''])[0]):
                return self.send(401, login_page('合言葉が違います。'), 'text/html; charset=utf-8')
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
        if not self.write_allowed():
            self.send(403, '拒否しました。')
            return None
        save = self.save_target(urllib.parse.urlsplit(self.path).path)
        if not save or not save[1]:
            self.send(404, 'ありません。')
            return None
        return save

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


class CaHandler(BaseHTTPRequestHandler):
    """Plain http on PORT+1, with https only: the CA certificate for the phone (no key, nothing else)."""
    server_version = 'lan-play-ca'
    sys_version = ''
    config = None
    tls = None
    https_port = 0

    def log_message(self, fmt, *args):
        sys.stderr.write(f'{self.client_address[0]} [ca] {fmt % args}\n')

    def send(self, status, body, ctype, extra=None):
        body = body.encode('utf-8') if isinstance(body, str) else body
        self.send_response(status)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != 'HEAD':
            self.wfile.write(body)

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        if not client_allowed(self.client_address[0]) or not host_allowed(self.headers.get('Host'), self.config.host_names):
            return self.send(403, '家のネットワークからのみ接続できます。', 'text/plain; charset=utf-8')
        path = urllib.parse.urlsplit(self.path).path
        if path in ('/', '/index.html'):
            return self.send(200, ca_page(self.https_port), 'text/html; charset=utf-8')
        if path == '/ca.crt':
            return self.send(200, self.tls.ca_der(), 'application/x-x509-ca-cert',
                             {'Content-Disposition': 'attachment; filename="gaemboy-lan-ca.cer"'})
        if path == '/ca.mobileconfig':
            return self.send(200, self.tls.mobileconfig(), 'application/x-apple-aspen-config',
                             {'Content-Disposition': 'attachment; filename="gaemboy-lan-ca.mobileconfig"'})
        return self.send(404, 'ありません。', 'text/plain; charset=utf-8')


class LanServer(ThreadingHTTPServer):
    """ThreadingHTTPServer with the TLS handshake in the connection's own thread (a slow or broken
    client never blocks the others)."""
    daemon_threads = True
    # On Windows SO_REUSEADDR lets a second server take a port that is already in use (both listen,
    # requests go to either): start fails instead ("port in use").
    allow_reuse_address = os.name != 'nt'
    ssl_context = None

    def finish_request(self, request, client_address):
        if not self.ssl_context:
            return super().finish_request(request, client_address)
        request.settimeout(30)
        try:
            conn = self.ssl_context.wrap_socket(request, server_side=True)
        except (ssl.SSLError, OSError):
            return
        try:
            self.RequestHandlerClass(conn, client_address, self)
        finally:
            try:
                conn.close()
            except OSError:
                pass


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


def init_tls(config):
    tls = Tls(config)
    made = tls.create_ca()
    tls.ensure_server()
    ips, dns = tls.wanted()
    print(f'{"created" if made else "kept"} the CA: {tls.ca_crt}')
    print(f'server certificate for {", ".join(ips + dns)} (keys stay in {tls.dir}, never commit or share them)')
    return tls


def make_servers(config):
    Handler.config = config
    Handler.saves = Saves(config)
    server = LanServer((config.bind, config.port), Handler)
    tls = Tls(config)
    ca_server = None
    if tls.has_ca():
        if tls.ensure_server():
            print('issued a new server certificate')
        server.ssl_context = tls.context()
        CaHandler.config, CaHandler.tls, CaHandler.https_port = config, tls, config.port
        ca_server = LanServer((config.bind, config.port + 1), CaHandler)
    return server, ca_server


def main(argv):
    if len(argv) >= 2 and argv[1] == 'init':
        return init_config(argv[2] if len(argv) > 2 else DEFAULT_CONFIG)
    if len(argv) >= 2 and argv[1] == 'init-tls':
        init_tls(Config(argv[2] if len(argv) > 2 else DEFAULT_CONFIG))
        return None
    if len(argv) > 2 or (len(argv) == 2 and argv[1] in ('-h', '--help')):
        raise SystemExit(__doc__)
    config = Config(argv[1] if len(argv) == 2 else DEFAULT_CONFIG)
    server, ca_server = make_servers(config)
    scheme = 'https' if server.ssl_context else 'http'
    games = config.library.games.values()
    print(f'PCで遊ぶ: {len(games)} games (MZ {sum(g["engine"] == "MZ" for g in games)}, '
          f'MV {sum(g["engine"] == "MV" for g in games)}), saves in {config.save_dir}')
    if config.library.rescan_later():
        print(f'  looking for games below {len(config.game_roots)} folders in the background (the list grows when done)')
    for a in lan_addresses() or ['<this PC\'s LAN IP>']:
        print(f'  address for the app: {scheme}://{a}:{config.port}/')
        if ca_server:
            print(f'  certificate for the phone (first time only): http://{a}:{config.port + 1}/')
    if not ca_server:
        print('  (http only: run "init-tls" to play inside the app on the phone)')
    print('  stop with Ctrl+C')
    if ca_server:
        threading.Thread(target=ca_server.serve_forever, daemon=True).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == '__main__':
    main(sys.argv)
