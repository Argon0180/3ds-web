"""Helper of lan-play.test.mjs: runs scripts/lan-play-server.py in this process against a fake game in
WORKDIR and prints, as JSON, what each request got. The peer address of every request can be set
(the server sees it as the TCP peer), so requests "from the internet" can be simulated.

usage: lan-play-check.py WORKDIR"""
import hashlib
import http.client
import importlib.util
import json
import sys
import threading
from pathlib import Path

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('lan', HERE.parent / 'scripts' / 'lan-play-server.py')
lan = importlib.util.module_from_spec(spec)
spec.loader.exec_module(lan)

work = Path(sys.argv[1])
game = work / 'game'
for rel, data in {
    'index.html': '<!DOCTYPE html><html><head><title>t</title></head><body><script src="js/main.js"></script></body></html>',
    'js/main.js': '// main', 'js/rmmz_core.js': '// core', 'data/System.json': '{}',
    'Game.exe': 'MZ', 'nw.dll': 'x', 'save/file1.rmmzsave': 'ORIGINAL-1', 'save/global.rmmzsave': 'ORIGINAL-G',
    'save/notes.txt': 'not a save', 'debug.log': 'log', 'package.json': '{}',
}.items():
    (game / rel).parent.mkdir(parents=True, exist_ok=True)
    (game / rel).write_text(data, encoding='utf-8', newline='')
(work / 'secret.txt').write_text('outside', encoding='utf-8')
(work / 'lan').mkdir(exist_ok=True)
config_path = work / 'lan' / 'config.json'
config_path.write_text(json.dumps({'port': 0, 'bind': '127.0.0.1', 'passphrase': 'TEST-PASS-1234', 'saveDir': '../saves',
                                   'hostNames': ['my-pc.local'], 'games': [{'id': 'g1', 'title': 'Game', 'path': '../game'}]}),
                       encoding='utf-8')


def digest(folder):
    return {p.relative_to(folder).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted(folder.rglob('*')) if p.is_file()}


before = digest(game / 'save')
config = lan.Config(config_path)


class Peer(lan.Handler):
    def setup(self):
        super().setup()
        self.client_address = (self.server.peer, 0)


Peer.config = config
Peer.saves = lan.Saves(config)
Peer.failures = {}
server = lan.ThreadingHTTPServer(('127.0.0.1', 0), Peer)
server.peer = '127.0.0.1'
threading.Thread(target=server.serve_forever, daemon=True).start()
port = server.server_address[1]
cookie = ''


def req(method, path, body=None, peer='192.168.1.20', host=None, headers=None, auth=True):
    server.peer = peer
    conn = http.client.HTTPConnection('127.0.0.1', port, timeout=10)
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
    out = {'status': r.status, 'body': r.read().decode('utf-8', 'replace'), 'headers': dict(r.getheaders())}
    conn.close()
    return out


result = {}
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
result['before_login_saves'] = req('GET', '/api/saves/g1/')['status']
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
result['index_has_shim'] = 'StorageManager' in index['body'] and '"g1"' in index['body']
result['asset'] = req('GET', '/games/g1/js/main.js')['status']
result['app_page'] = req('GET', '/app/rpgmz.html')['status']
paths = {
    'runtime_exe': '/games/g1/Game.exe', 'runtime_dll': '/games/g1/nw.dll', 'package_json': '/games/g1/package.json',
    'save_dir': '/games/g1/save/file1.rmmzsave', 'log': '/games/g1/debug.log',
    'dotdot': '/games/g1/js/../../secret.txt', 'dotdot_encoded': '/games/g1/js/%2e%2e/%2e%2e/secret.txt',
    'dotdot_double_encoded': '/games/g1/js/%252e%252e/secret.txt', 'backslash': '/games/g1/js/..%5c..%5csecret.txt',
    'absolute': '/games/g1/%2Fetc%2Fpasswd', 'drive': '/games/g1/C:/Windows/win.ini', 'save_via_js': '/games/g1/js/../save/file1.rmmzsave',
    'unknown_game': '/games/zz/index.html', 'app_other_file': '/app/../scripts/lan-play-server.py', 'app_unlisted': '/app/index.html',
    'nul': '/games/g1/js/main.js%00.png',
}
result['blocked'] = {k: req('GET', p)['status'] for k, p in paths.items()}
# saves: first start copies save/*.rmmzsave once; writes go to the dedicated folder only
result['save_list'] = json.loads(req('GET', '/api/saves/g1/')['body'])
result['save_read_copy'] = req('GET', '/api/saves/g1/file1')['body']
hdr = {'X-LAN-Play': '1', 'Content-Type': 'text/plain; charset=utf-8'}
result['save_put'] = req('PUT', '/api/saves/g1/file2', 'NEW-2', headers=hdr)['status']
result['save_overwrite'] = req('PUT', '/api/saves/g1/file1', 'NEW-1', headers=hdr)['status']
result['save_put_no_header'] = req('PUT', '/api/saves/g1/file3', 'X', headers={'Content-Type': 'text/plain'})['status']
result['save_put_cross_site'] = req('PUT', '/api/saves/g1/file3', 'X', headers={**hdr, 'Origin': 'https://evil.example.com'})['status']
result['save_put_bad_name'] = req('PUT', '/api/saves/g1/..%2f..%2fgame%2fsave%2ffile1', 'X', headers=hdr)['status']
result['save_put_public_peer'] = req('PUT', '/api/saves/g1/file4', 'X', peer='203.0.113.9', headers=hdr)['status']
result['save_delete'] = req('DELETE', '/api/saves/g1/file2', headers=hdr)['status']
result['save_list_after'] = json.loads(req('GET', '/api/saves/g1/')['body'])
result['save_read_after'] = req('GET', '/api/saves/g1/file1')['body']
saves = work / 'saves' / 'g1'
result['save_dir_files'] = sorted(p.name.split('.removed-')[0] + ('.removed' if '.removed-' in p.name else '') for p in saves.iterdir())
result['original_save_unchanged'] = digest(game / 'save') == before
result['logout'] = req('POST', '/logout')['status']
server.shutdown()
print(json.dumps(result, ensure_ascii=False))
