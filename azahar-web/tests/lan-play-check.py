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
    'save/notes.txt': 'not a save', 'debug.log': 'log', 'package.json': '{}',
}.items():
    (game / rel).parent.mkdir(parents=True, exist_ok=True)
    (game / rel).write_text(data, encoding='utf-8', newline='')
(work / 'secret.txt').write_text('outside', encoding='utf-8')
(work / 'lan').mkdir(exist_ok=True)
config_path = work / 'lan' / 'config.json'
config_path.write_text(json.dumps({'port': 0, 'bind': '127.0.0.1', 'passphrase': 'TEST-PASS-1234', 'saveDir': '../saves',
                                   'tlsDir': '../tls', 'hostNames': ['my-pc.local'],
                                   'games': [{'id': 'g1', 'title': 'Game', 'path': '../game'}]}), encoding='utf-8')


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
    'nul': '/games/g1/js/main.js%00.png', 'save_api_traversal': '/games/g1/__lan/saves/..%2f..%2fsave%2ffile1',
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
