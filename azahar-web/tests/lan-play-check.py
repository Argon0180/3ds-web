"""Helper of lan-play.test.mjs: runs scripts/lan-play-server.py in this process against a fake game in
WORKDIR and prints, as JSON, what each request got. The peer address of every request can be set
(the server sees it as the TCP peer), so requests "from the internet" can be simulated. With openssl
available it also creates a CA and certificates in WORKDIR and checks https.

usage: lan-play-check.py WORKDIR"""
import sys

sys.dont_write_bytecode = True
import hashlib  # noqa: E402
import http.client  # noqa: E402
import importlib.util  # noqa: E402
import json  # noqa: E402
import socket  # noqa: E402
import ssl  # noqa: E402
import threading  # noqa: E402
from pathlib import Path  # noqa: E402

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('lan', HERE.parent / 'scripts' / 'lan-play-server.py')
lan = importlib.util.module_from_spec(spec)
spec.loader.exec_module(lan)

work = Path(sys.argv[1])
game = work / 'game'
for rel, data in {
    'index.html': '<!DOCTYPE html><html><head><title>t</title></head><body><script src="js/main.js"></script></body></html>',
    'js/main.js': '// main', 'js/rmmz_core.js': '// core', 'data/System.json': '{}', 'audio/se/beep.ogg': '0123456789',
    'Game.exe': 'MZ', 'nw.dll': 'x', 'save/file1.rmmzsave': 'ORIGINAL-1', 'save/global.rmmzsave': 'ORIGINAL-G',
    'save/notes.txt': 'not a save', 'dataEx/Particles.json': '{}', 'game_messages.csv': 'a,b', 'resources.pak': 'x', 'credits.html': 'x', '.git/config': 'x', 'locales/ja.pak': 'x', 'debug.log': 'log', 'package.json': '{}',
}.items():
    (game / rel).parent.mkdir(parents=True, exist_ok=True)
    (game / rel).write_text(data, encoding='utf-8', newline='')
(work / 'secret.txt').write_text('outside', encoding='utf-8')
# parent folders searched for games ("gameRoots"): MV with www/ (listed in "games" too), MV without
# www/ and an identical copy of it, MZ, a game deeper than "scanDepth", runtimes and archives
MV_HTML = '<!DOCTYPE html><html><head><meta charset="utf-8"><title>mv</title></head><body><script src="js/rpg_core.js"></script></body></html>'
PLUGINS = 'var $plugins =\n[{"name":"NeedsPc","status":true,"parameters":{}},{"name":"Guarded","status":true,"parameters":{}},{"name":"Off","status":false,"parameters":{}}];\n'
roots = work / 'roots'
mv2 = {'index.html': MV_HTML, 'js/rpg_core.js': '// mv core', 'js/plugins.js': 'var $plugins = [];',
       'data/System.json': '{"gameTitle":"MV Two","locale":"en_US"}', 'audio/se/a.ogg': 'OggS'}
for rel, data in {
    'A/MVgame/Game.exe': 'MV', 'A/MVgame/package.json': '{"window":{"title":"Pkg"}}', 'A/MVgame/www/index.html': MV_HTML,
    'A/MVgame/www/js/rpg_core.js': '// mv core', 'A/MVgame/www/js/plugins.js': PLUGINS,
    'A/MVgame/www/js/plugins/NeedsPc.js': "var fs = require('fs');", 'A/MVgame/www/js/plugins/Guarded.js': "if (Utils.isNwjs()) { require('fs'); }",
    'A/MVgame/www/js/plugins/Off.js': "require('x');", 'A/MVgame/www/data/System.json': '{"gameTitle":"MVゲーム","locale":"ja_JP"}',
    'A/MVgame/www/audio/bgm/a.ogg': 'OggS-bgm', 'A/MVgame/www/save/file1.rpgsave': 'MV-ORIGINAL-1', 'A/MVgame/www/save/global.rpgsave': 'MV-G',
    'A/MVgame/node_modules/x/js/rpg_core.js': '//', 'A/MVgame/node_modules/x/index.html': 'x',
    **{f'A/deep/sub/MV2/{k}': v for k, v in mv2.items()}, **{f'B/copy/MV2/{k}': v for k, v in mv2.items()},
    'MZok/index.html': '<html><head></head></html>', 'MZok/js/rmmz_core.js': '//', 'MZok/js/libs/vorbisdecoder.js': '// decoder',
    'MZok/data/System.json': '{"gameTitle":"MZゲーム","advanced":{"screenWidth":1280,"screenHeight":720}}',
    'C/1/2/3/MZdeep/index.html': 'x', 'C/1/2/3/MZdeep/js/rmmz_core.js': '//', 'packed.zip': 'PK',
}.items():
    (roots / rel).parent.mkdir(parents=True, exist_ok=True)
    (roots / rel).write_text(data, encoding='utf-8', newline='')
(work / 'lan').mkdir(exist_ok=True)
config_path = work / 'lan' / 'config.json'
config_path.write_text(json.dumps({'port': 0, 'bind': '127.0.0.1', 'passphrase': 'TEST-PASS-1234', 'saveDir': '../saves',
                                   'tlsDir': '../tls', 'hostNames': ['my-pc.local'],
                                   'games': [{'id': 'g1', 'title': 'Game', 'path': '../game'},
                                             {'id': 'mvfix', 'title': 'MV固定', 'path': '../roots/A/MVgame'}],
                                   'gameRoots': ['../roots'], 'scanDepth': 4}), encoding='utf-8')


def digest(folder):
    return {p.relative_to(folder).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted(folder.rglob('*')) if p.is_file()}


before = digest(game / 'save')
result = {}
before_roots = digest(roots)
config = lan.Config(config_path)
result['games_before_scan'] = sorted(config.library.games)
result['rescan_direct'] = config.library.rescan()
result['cache_written'] = (work / 'lan' / 'games-cache.json').is_file()


class Peer(lan.Handler):
    def setup(self):
        super().setup()
        self.client_address = (self.server.peer, 0)


Peer.config = config
Peer.saves = lan.Saves(config)
Peer.failures = {}
server = lan.LanServer(('127.0.0.1', 0), Peer)
server.peer = '127.0.0.1'
threading.Thread(target=server.serve_forever, daemon=True).start()
port = server.server_address[1]
cookie = ''
APP = 'https://3ds-web.pocket-lab.workers.dev'


def req(method, path, body=None, peer='192.168.1.20', host=None, headers=None, auth=True, target=None):
    srv = target or server
    srv.peer = peer
    conn = http.client.HTTPConnection('127.0.0.1', srv.server_address[1], timeout=10)
    h = {'Host': host or f'192.168.1.5:{port}'}
    if auth and cookie:
        h['Cookie'] = cookie
    h.update(headers or {})
    conn.putrequest(method, path, skip_host=True, skip_accept_encoding=True)
    for k, v in h.items():
        conn.putheader(k, v)
    data = body.encode() if isinstance(body, str) else body
    conn.putheader('Content-Length', str(len(data or b'')))
    conn.endheaders(data)
    r = conn.getresponse()
    raw = r.read()
    out = {'status': r.status, 'body': raw.decode('utf-8', 'replace'), 'headers': dict(r.getheaders())}
    conn.close()
    return out


# network gate (before login): spoofed forwarding headers do not help a public peer
result['public_peer'] = req('GET', '/', peer='203.0.113.9')['status']
result['public_peer_spoofed_xff'] = req('GET', '/', peer='8.8.8.8', headers={'X-Forwarded-For': '192.168.1.20', 'X-Real-IP': '127.0.0.1', 'Forwarded': 'for=192.168.1.20'})['status']
result['public_v6_peer'] = req('GET', '/', peer='2001:db8::1')['status']
result['mapped_public_peer'] = req('GET', '/', peer='::ffff:8.8.8.8')['status']
result['private_peer'] = req('GET', '/', peer='192.168.1.20')['status']
result['loopback_peer'] = req('GET', '/', peer='127.0.0.1')['status']
result['rebind_host'] = req('GET', '/', host='evil.example.com')['status']
result['configured_host'] = req('GET', '/', host='my-pc.local:8765')['status']
# login
result['before_login_game'] = req('GET', '/games/g1/index.html')['status']
result['before_login_saves'] = req('GET', '/games/g1/__lan/saves/')['status']
result['wrong_pass'] = req('POST', '/login', 'passphrase=WRONG', headers={'Content-Type': 'application/x-www-form-urlencoded'})['status']
result['cross_site_login'] = req('POST', '/login', 'passphrase=test-pass-1234', headers={'Origin': 'https://evil.example.com'})['status']
login = req('POST', '/login', 'passphrase=test pass 1234', headers={'Content-Type': 'application/x-www-form-urlencoded'})
result['login'] = login['status']
set_cookie = login['headers'].get('Set-Cookie', '')
result['cookie_flags'] = {'httponly': 'HttpOnly' in set_cookie, 'samesite': 'SameSite=' in set_cookie, 'path': 'Path=/' in set_cookie}
cookie = set_cookie.split(';')[0]
result['forged_cookie'] = req('GET', '/api/games', headers={'Cookie': 'gb3ds_lan=v1.9999999999.AAAA'}, auth=False)['status']
result['public_peer_with_cookie'] = req('GET', '/api/games', peer='203.0.113.9')['status']
# files
index = req('GET', '/games/g1/index.html')
result['index'] = index['status']
result['index_has_shim'] = 'StorageManager' in index['body'] and "'__lan/saves/'" in index['body']
result['asset'] = req('GET', '/games/g1/js/main.js')['status']
result['plugin_folder'] = req('GET', '/games/g1/dataEx/Particles.json')['status']  # a folder of a plugin
result['top_data_file'] = req('GET', '/games/g1/game_messages.csv')['status']  # beside index.html
result['app_page'] = req('GET', '/app/rpgmz.html')['status']
result['app_lan_module'] = req('GET', '/app/gaemboy3ds-lan.js')['status']
rng = req('GET', '/games/g1/audio/se/beep.ogg', headers={'Range': 'bytes=2-5'})
result['range'] = [rng['status'], rng['body'], rng['headers'].get('Content-Range')]
result['range_bad'] = req('GET', '/games/g1/audio/se/beep.ogg', headers={'Range': 'bytes=50-60'})['status']
paths = {
    'runtime_exe': '/games/g1/Game.exe', 'runtime_dll': '/games/g1/nw.dll', 'package_json': '/games/g1/package.json',
    'save_dir': '/games/g1/save/file1.rmmzsave', 'log': '/games/g1/debug.log',
    'dotdot': '/games/g1/js/../../secret.txt', 'dotdot_encoded': '/games/g1/js/%2e%2e/%2e%2e/secret.txt',
    'dotdot_double_encoded': '/games/g1/js/%252e%252e/secret.txt', 'backslash': '/games/g1/js/..%5c..%5csecret.txt',
    'absolute': '/games/g1/%2Fetc%2Fpasswd', 'drive': '/games/g1/C:/Windows/win.ini', 'save_via_js': '/games/g1/js/../save/file1.rmmzsave',
    'unknown_game': '/games/zz/index.html', 'app_other_file': '/app/../scripts/lan-play-server.py', 'app_unlisted': '/app/index.html',
    'nul': '/games/g1/js/main.js%00.png', 'git_dir': '/games/g1/.git/config', 'pak': '/games/g1/resources.pak', 'credits_html': '/games/g1/credits.html', 'save_dir_upper': '/games/g1/SAVE/file1.rmmzsave', 'locales': '/games/g1/locales/ja.pak', 'save_api_traversal': '/games/g1/__lan/saves/..%2f..%2fsave%2ffile1',
}
result['blocked'] = {k: req('GET', p)['status'] for k, p in paths.items()}
# saves: first start copies save/*.rmmzsave once; writes go to the dedicated folder only
result['save_list'] = json.loads(req('GET', '/games/g1/__lan/saves/')['body'])
result['save_read_copy'] = req('GET', '/games/g1/__lan/saves/file1')['body']
hdr = {'X-LAN-Play': '1', 'Content-Type': 'text/plain; charset=utf-8'}
result['save_put'] = req('PUT', '/games/g1/__lan/saves/file2', 'NEW-2', headers=hdr)['status']
result['save_overwrite'] = req('PUT', '/games/g1/__lan/saves/file1', 'NEW-1', headers=hdr)['status']
result['save_put_no_header'] = req('PUT', '/games/g1/__lan/saves/file3', 'X', headers={'Content-Type': 'text/plain'})['status']
result['save_put_cross_site'] = req('PUT', '/games/g1/__lan/saves/file3', 'X', headers={**hdr, 'Origin': 'https://evil.example.com'})['status']
result['save_put_bad_name'] = req('PUT', '/games/g1/__lan/saves/..%2f..%2fgame%2fsave%2ffile1', 'X', headers=hdr)['status']
result['save_put_public_peer'] = req('PUT', '/games/g1/__lan/saves/file4', 'X', peer='203.0.113.9', headers=hdr)['status']
result['save_delete'] = req('DELETE', '/games/g1/__lan/saves/file2', headers=hdr)['status']
result['save_list_after'] = json.loads(req('GET', '/games/g1/__lan/saves/')['body'])
result['save_read_after'] = req('GET', '/games/g1/__lan/saves/file1')['body']
result['logout'] = req('POST', '/logout')['status']
cookie = ''

# the web app: CORS for its origins only, token instead of cookies
pre = req('OPTIONS', '/games/g1/index.html', headers={'Origin': APP, 'Access-Control-Request-Method': 'GET',
                                                      'Access-Control-Request-Headers': 'authorization',
                                                      'Access-Control-Request-Private-Network': 'true'})
result['preflight_app'] = [pre['status'], pre['headers'].get('Access-Control-Allow-Origin'),
                           'Authorization' in pre['headers'].get('Access-Control-Allow-Headers', ''),
                           pre['headers'].get('Access-Control-Allow-Private-Network')]
pre_dev = req('OPTIONS', '/api/games', headers={'Origin': 'http://localhost:8791', 'Access-Control-Request-Method': 'GET'})
result['preflight_dev'] = [pre_dev['status'], pre_dev['headers'].get('Access-Control-Allow-Origin')]
pre_bad = req('OPTIONS', '/api/games', headers={'Origin': 'https://evil.example.com', 'Access-Control-Request-Method': 'GET'})
result['preflight_other'] = [pre_bad['status'], pre_bad['headers'].get('Access-Control-Allow-Origin')]
result['preflight_lookalike'] = req('OPTIONS', '/api/games', headers={'Origin': 'https://3ds-web.pocket-lab.workers.dev.evil.example.com'})['status']
result['preflight_public_peer'] = req('OPTIONS', '/api/games', peer='8.8.8.8', headers={'Origin': APP})['status']
jhdr = {'Origin': APP, 'Content-Type': 'application/json'}
result['token_bad'] = req('POST', '/api/token', json.dumps({'passphrase': 'nope'}), headers=jhdr)['status']
result['token_other_site'] = req('POST', '/api/token', json.dumps({'passphrase': 'TEST-PASS-1234'}), headers={**jhdr, 'Origin': 'https://evil.example.com'})['status']
tok = req('POST', '/api/token', json.dumps({'passphrase': 'test-pass-1234'}), headers=jhdr)
token = json.loads(tok['body']).get('token', '')
result['token'] = [tok['status'], tok['headers'].get('Access-Control-Allow-Origin'), bool(token), 'Set-Cookie' in tok['headers']]
bearer = {'Origin': APP, 'Authorization': f'Bearer {token}'}
games = req('GET', '/api/games', headers=bearer)
result['bearer_games'] = [games['status'], games['headers'].get('Access-Control-Allow-Origin'), games['headers'].get('Cross-Origin-Resource-Policy')]
result['bearer_bad'] = req('GET', '/api/games', headers={**bearer, 'Authorization': 'Bearer v1.9999999999.AAAA'})['status']
result['bearer_other_site_no_cors'] = req('GET', '/api/games', headers={**bearer, 'Origin': 'https://evil.example.com'})['headers'].get('Access-Control-Allow-Origin')
result['bearer_index'] = req('GET', '/games/g1/index.html', headers=bearer)['status']
result['bearer_save_put'] = req('PUT', '/games/g1/__lan/saves/file5', 'APP-5', headers={**bearer, **hdr})['status']
result['bearer_save_put_other_site'] = req('PUT', '/games/g1/__lan/saves/file6', 'X', headers={**bearer, **hdr, 'Origin': 'https://evil.example.com'})['status']
result['bearer_save_read'] = req('GET', '/games/g1/__lan/saves/file5', headers=bearer)['body']
result['bearer_runtime'] = req('GET', '/games/g1/Game.exe', headers=bearer)['status']

# games found below gameRoots, MV
mv_api = json.loads(req('GET', '/api/games', headers=bearer)['body'])
result['api_games'] = sorted((g['id'] if not g['id'].startswith(('g1', 'mvfix')) and len(g['id']) != 12 else ('<hex>' if len(g['id']) == 12 else g['id']),
                              g['title'], g['engine'], g['check'], sorted(g)) for g in mv_api)
mv2_id = next(g['id'] for g in mv_api if g['title'] == 'MV Two')
mz_id = next(g['id'] for g in mv_api if g['title'] == 'MZゲーム')
detail = json.loads(req('GET', f'/api/games/{mv2_id}', headers=bearer)['body'])
result['detail_mv2'] = {k: detail.get(k) for k in ('engine', 'language', 'screen', 'relPath', 'check', 'fixed', 'audio')}
result['detail_mv2_has'] = sorted(k for k in ('size', 'files', 'updated', 'parent', 'copies', 'contentSize') if detail.get(k))
fix = json.loads(req('GET', '/api/games/mvfix', headers=bearer)['body'])
result['detail_mvfix'] = {k: fix.get(k) for k in ('title', 'engine', 'language', 'check', 'fixed', 'saves')}
result['detail_mvfix_pc_only'] = fix.get('pcOnly')
result['detail_mz'] = {k: json.loads(req('GET', f'/api/games/{mz_id}', headers=bearer)['body']).get(k) for k in ('engine', 'screen', 'title')}
result['detail_unknown'] = req('GET', '/api/games/zzz', headers=bearer)['status']
scan_status = json.loads(req('GET', '/api/scan', headers=bearer)['body'])
result['scan_status'] = {k: scan_status.get(k) for k in ('MZ', 'MV', 'merged', 'found', 'archives', 'scanning')}
result['scan_depth_limited'] = scan_status.get('depthLimited', 0) >= 1
result['rescan_no_header'] = req('POST', '/api/rescan', '', headers=bearer)['status']
result['rescan_no_login'] = req('POST', '/api/rescan', '', headers={'X-LAN-Play': '1'}, auth=False)['status']
result['rescan_other_site'] = req('POST', '/api/rescan', '', headers={**bearer, 'X-LAN-Play': '1', 'Origin': 'https://evil.example.com', 'Authorization': f'Bearer {token}'})['status']
result['rescan'] = req('POST', '/api/rescan', '', headers={**bearer, 'X-LAN-Play': '1'})['status']
for _ in range(100):
    if not config.library.scanning:
        break
    __import__('time').sleep(0.05)
result['rescan_reused'] = config.library.status().get('reused')
mv_index = req('GET', '/games/mvfix/index.html', headers=bearer)
body = mv_index['body']
result['mv_index'] = [mv_index['status'], '"saves": "server"' in body and '"id": "mvfix"' in body, 'saveToForage' in body,
                      body.index('window.__rpgmv') < body.index('<title>mv</title>'), 'gb3ds-mv:' in body]
result['mz_index_shim'] = 'saveToForage' in req('GET', '/games/g1/index.html', headers=bearer)['body']
result['mv_files'] = {p: req('GET', f'/games/mvfix/{p}', headers=bearer)['status'] for p in (
    'js/rpg_core.js', 'audio/bgm/a.ogg', 'Game.exe', 'package.json', 'www/js/rpg_core.js', 'save/file1.rpgsave',
    'node_modules/x/index.html', 'js/../../Game.exe')}
dec = req('GET', '/games/mvfix/__lan/vorbisdecoder.js', headers=bearer)
result['mv_decoder'] = [dec['status'], dec['body']]
result['mv_save_list'] = json.loads(req('GET', '/games/mvfix/__lan/saves/', headers=bearer)['body'])
result['mv_save_read'] = req('GET', '/games/mvfix/__lan/saves/file1', headers=bearer)['body']
result['mv_save_put'] = req('PUT', '/games/mvfix/__lan/saves/file2', 'MV-NEW-2', headers={**bearer, **hdr})['status']
result['mv2_save_list'] = json.loads(req('GET', f'/games/{mv2_id}/__lan/saves/', headers=bearer)['body'])
result['mv_save_files'] = sorted(p.name for p in (work / 'saves' / 'mvfix').iterdir())
result['mv_hashed_id_dropped'] = lan.rpgmaker_scan.game_id(roots / 'A' / 'MVgame') not in config.library.games
# library: automatic tags, the user's tags / states / saved filters (library-meta.json), launch test results
(work / 'lan' / 'smoke-results.json').write_text(json.dumps({'version': 1, 'results': {'mvfix': {'status': 'ok'}, 'g1': {'status': 'fail', 'reason': 'x'}}}), encoding='utf-8')
lib = json.loads(req('GET', '/api/library', headers=bearer)['body'])
by = {g['id']: g for g in lib['games']}
result['library_groups'] = lib['groups']
result['library_mvfix'] = {k: by['mvfix'][k] for k in ('auto', 'state', 'fav', 'tags')}
result['library_played'] = {i: [by[i]['state'], by[i]['played'] > 0, by[i]['added'] > 0] for i in ('g1', 'mvfix')}
result['library_g1_run'] = by['g1']['auto']['run']
result['library_before_login'] = req('GET', '/api/library', auth=False)['status']
jw = {**bearer, 'X-LAN-Play': '1', 'Content-Type': 'application/json'}


def meta(op, headers=None):
    r = req('POST', '/api/meta', json.dumps(op, ensure_ascii=False), headers=jw if headers is None else headers)
    return r['status'], (json.loads(r['body']) if r['status'] == 200 else None)


result['meta_no_login'] = req('POST', '/api/meta', '{"op":"fav","ids":["g1"],"on":true}', auth=False, headers={'X-LAN-Play': '1', 'Content-Type': 'application/json'})['status']
result['meta_no_header'] = meta({'op': 'fav', 'ids': ['g1'], 'on': True}, headers={**bearer, 'Content-Type': 'application/json'})[0]
result['meta_other_site'] = meta({'op': 'fav', 'ids': ['g1'], 'on': True}, headers={**jw, 'Origin': 'https://evil.example.com'})[0]
result['meta_public_peer'] = req('POST', '/api/meta', '{"op":"fav","ids":["g1"],"on":true}', peer='203.0.113.9', headers=jw)['status']
result['meta_bad'] = [meta(o)[0] for o in ({'op': 'state', 'ids': ['g1'], 'state': '削除'}, {'op': 'state', 'ids': ['nope'], 'state': 'クリア'},
                                           {'op': 'tag', 'ids': ['g1'], 'tag': 'u99', 'on': True}, {'op': 'createTag', 'name': 'x' * 31},
                                           {'op': 'saveFilter', 'name': 'f', 'keys': ['evil:<script>']}, {'op': 'nuke'}, [1])]
meta_file = work / 'lan' / 'library-meta.json'
result['meta_file_before_ops'] = meta_file.is_file()
st, r1 = meta({'op': 'createTag', 'name': '  RPG  '})
result['meta_create'] = [st, r1['result'], r1['tags']]
result['meta_create_same'] = meta({'op': 'createTag', 'name': 'RPG'})[1]['result']
tag2 = meta({'op': 'createTag', 'name': '短い'})[1]['result']['id']
st, r = meta({'op': 'tag', 'ids': ['g1', 'mvfix'], 'tag': 'u1', 'on': True})
result['meta_bulk_tag'] = [st, sorted(g['id'] for g in r['games'] if 'u1' in g['tags'])]
meta({'op': 'tag', 'ids': ['mvfix'], 'tag': tag2, 'on': True})
meta({'op': 'tag', 'ids': ['g1'], 'tag': 'u1', 'on': False})
st, r = meta({'op': 'state', 'ids': ['g1', 'mvfix'], 'state': 'クリア'})
result['meta_state'] = sorted((g['id'], g['state']) for g in r['games'] if g['id'] in ('g1', 'mvfix'))
meta({'op': 'fav', 'ids': ['mvfix'], 'on': True})
req('GET', '/games/g1/index.html', headers=bearer)  # played again: the state the user chose stays
st, r = meta({'op': 'renameTag', 'tag': 'u1', 'name': 'ロールプレイング'})
result['meta_rename'] = [st, r['tags'], meta({'op': 'renameTag', 'tag': 'u1', 'name': '短い'})[0]]
st, r = meta({'op': 'saveFilter', 'name': 'MVの短い', 'keys': ['engine:MV', f'user:{tag2}', 'fav'], 'q': 'mv', 'sort': 'title'})
result['meta_filter'] = [st, r['result']]
st, r = meta({'op': 'deleteTag', 'tag': tag2})
result['meta_delete_tag'] = [st, r['tags'], r['filters'][0]['keys'], [g['tags'] for g in r['games'] if g['id'] == 'mvfix'][0]]
lib = json.loads(req('GET', '/api/library', headers=bearer)['body'])
by = {g['id']: g for g in lib['games']}
result['meta_after'] = {i: [by[i]['state'], by[i]['fav'], by[i]['tags']] for i in ('g1', 'mvfix')}
result['meta_files'] = sorted(f.name for f in meta_file.parent.iterdir() if f.name.startswith(('library-meta', '.library-meta')))
saved = json.loads(meta_file.read_text(encoding='utf-8'))
result['meta_saved_g1'] = {k: saved['games']['g1'].get(k) for k in ('state', 'stateBy')}
st, r = meta({'op': 'deleteFilter', 'id': 'f1'})
result['meta_delete_filter'] = [st, r['filters']]
# a broken file falls back to the copy before; a failed write leaves the file as it was
meta_file.write_text('{broken', encoding='utf-8')
result['meta_from_backup'] = sorted(t['name'] for t in lan.Meta(meta_file).data['tags'])
good = meta_file.with_name('good.json')
good.write_text('{"version":1,"tags":[{"id":"u1","name":"A"}],"games":{},"filters":[]}', encoding='utf-8')
m = lan.Meta(good)
real_replace = lan.os.replace
lan.os.replace = lambda *a: (_ for _ in ()).throw(OSError('disk full'))
try:
    m.apply({'op': 'createTag', 'name': 'B'}, lambda i: True)
    result['meta_failed_write'] = 'no error'
except OSError:
    result['meta_failed_write'] = [json.loads(good.read_text(encoding='utf-8'))['tags'], sorted(f.name for f in good.parent.glob('.good.json.*.tmp'))]  # no temporary file left
finally:
    lan.os.replace = real_replace
result['roots_unchanged'] = digest(roots) == before_roots

saves = work / 'saves' / 'g1'
result['save_dir_files'] = sorted(p.name.split('.removed-')[0] + ('.removed' if '.removed-' in p.name else '') for p in saves.iterdir())
result['original_save_unchanged'] = digest(game / 'save') == before
server.shutdown()

# https: CA with nameConstraints, server certificate, CA download page
try:
    lan.find_openssl()
    has_openssl = True
except SystemExit:
    has_openssl = False
result['tls'] = None
if has_openssl:
    tls = lan.Tls(config)
    tls.create_ca()
    tls.ensure_server()
    tls.issue(['127.0.0.1', '8.8.8.8'], ['localhost', 'evil.example.com'], tls.dir / 'bad.crt', tls.dir / 'bad.key')
    meta = json.loads(tls.meta.read_text(encoding='utf-8'))
    t = {'reissue_needed': tls.ensure_server(), 'days': round((meta['notAfter'] - __import__('time').time()) / 86400),
         'ips_have_loopback': '127.0.0.1' in meta['ips'], 'dns': meta['dns']}

    def serve_tls(crt, key):
        srv = lan.LanServer(('127.0.0.1', 0), Peer)
        srv.peer = '127.0.0.1'
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.load_cert_chain(crt, key)
        srv.ssl_context = ctx
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        return srv

    def handshake(srv, name):
        client = ssl.create_default_context(cafile=str(tls.ca_crt))
        p = srv.server_address[1]
        try:
            with socket.create_connection(('127.0.0.1', p), timeout=10) as raw, client.wrap_socket(raw, server_hostname=name) as s:
                lines = ['GET /api/games HTTP/1.1', f'Host: {name}:{p}', f'Authorization: Bearer {token}', 'Connection: close', '', '']
                s.sendall('\r\n'.join(lines).encode())
                data = b''
                while chunk := s.recv(4096):
                    data += chunk
                return int(data.split(b' ')[1])
        except ssl.SSLCertVerificationError as e:
            return f'verify-error: {e.verify_message}'

    good = serve_tls(tls.crt, tls.key)
    t['https_ip'] = handshake(good, '127.0.0.1')
    t['https_localhost'] = handshake(good, 'localhost')
    good.shutdown()
    bad = serve_tls(tls.dir / 'bad.crt', tls.dir / 'bad.key')
    t['https_outside_constraints'] = handshake(bad, '127.0.0.1')
    bad.shutdown()
    lan.CaHandler.config, lan.CaHandler.tls, lan.CaHandler.https_port = config, tls, 8765
    ca = lan.LanServer(('127.0.0.1', 0), lan.CaHandler)
    threading.Thread(target=ca.serve_forever, daemon=True).start()

    def ca_get(path, host='192.168.1.5:8766'):
        conn = http.client.HTTPConnection('127.0.0.1', ca.server_address[1], timeout=10)
        conn.request('GET', path, headers={'Host': host})
        r = conn.getresponse()
        body = r.read()
        conn.close()
        return r.status, body, r.getheader('Content-Type')
    status, body, ctype = ca_get('/ca.crt')
    t['ca_crt'] = [status, body == tls.ca_der(), ctype]
    status, body, ctype = ca_get('/ca.mobileconfig')
    t['ca_mobileconfig'] = [status, b'com.apple.security.root' in body, b'PRIVATE KEY' in body, ctype]
    t['ca_page'] = ca_get('/')[0]
    t['ca_blocked'] = {p: ca_get(p)[0] for p in ('/ca.key', '/server.key', '/server.crt', '/games/g1/index.html', '/api/games', '/../ca.key')}
    t['ca_rebind'] = ca_get('/ca.crt', host='evil.example.com')[0]
    ca.shutdown()
    result['tls'] = t
print(json.dumps(result, ensure_ascii=False))
