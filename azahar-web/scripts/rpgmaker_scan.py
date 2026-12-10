"""Finds RPG Maker MZ / MV games below parent folders and describes them (read only).

Used by lan-play-server.py ("gameRoots" of its config) and its tests; the data is meant for the
later steps too (tags, search, packages), so every game carries what is cheap to know now.

A game is a folder with
  MZ: js/rmmz_core.js (and index.html)                   -> the folder is the content
  MV: www/js/rpg_core.js (and www/index.html)            -> www is the content (NW.js layout)
      js/rpg_core.js (and index.html)                    -> the folder is the content
The walk stops at a game (nothing inside a game is another game), never enters NW.js runtimes,
node_modules, save folders or the game asset folders, does not follow links or junctions, and
goes at most MAX_DEPTH folders below a parent folder. Identical copies (same engine, same
data/System.json, same number and size of content files) are merged into one game.

usage: rpgmaker_scan.py FOLDER... (prints a summary; writes nothing)"""
import hashlib
import json
import os
import re
import sys
import time
from pathlib import Path

MAX_DEPTH = 6
SCAN_VERSION = 2  # cached entries of another version are read again
SKIP_DIRS = {
    'node_modules', 'save', 'locales', 'swiftshader', 'pnacl', '$recycle.bin', 'system volume information', '.git',
    # game asset folders: never a game inside
    'audio', 'img', 'data', 'js', 'fonts', 'movies', 'icon', 'css', 'effects',
}
ARCHIVES = ('.zip', '.rar', '.7z')
PC_ONLY = {'require': re.compile(r'\brequire\s*\('), 'nw': re.compile(r'\bnw\.(?:Window|App|Shell|gui|Menu|Clipboard)\b|\brequire\(\s*["\']nw\.gui'),
           'process': re.compile(r'\bprocess\.(?:env|platform|execPath|mainModule|argv|cwd|exit)\b')}
# a plugin checking for NW.js / Node.js / a CommonJS loader first runs in a browser too
GUARD = re.compile(r'isNwjs|isLocalMode|typeof\s+(?:require|process|nw|exports|module)\b|typeof\s+window\.(?:require|nw|process)\b'
                   r'|isTest\(|isOptionValid|window\.require|window\.process|\b(?:require|process|nw)\s*&&')
SAVE_EXT = {'MZ': '.rmmzsave', 'MV': '.rpgsave'}


def detect(folder):
    """(engine, content folder) for a game folder, else None."""
    folder = Path(folder)
    if (folder / 'js' / 'rmmz_core.js').is_file() and (folder / 'index.html').is_file():
        return 'MZ', folder
    if (folder / 'www' / 'js' / 'rpg_core.js').is_file() and (folder / 'www' / 'index.html').is_file():
        return 'MV', folder / 'www'
    if (folder / 'js' / 'rpg_core.js').is_file() and (folder / 'index.html').is_file():
        return 'MV', folder
    return None


def game_id(root):
    """Stable id from the game folder's path (same folder, same id: saves and layouts follow it)."""
    norm = os.path.normcase(os.path.normpath(str(Path(root).resolve())))
    return hashlib.sha1(norm.encode('utf-8')).hexdigest()[:12]


def _is_link(entry):
    try:
        return entry.is_symlink() or (hasattr(os.path, 'isjunction') and os.path.isjunction(entry.path))
    except OSError:
        return True


def walk(parents, max_depth=MAX_DEPTH):
    """Yields (parent, game folder, engine, content) and fills stats."""
    stats = {'depthLimited': 0, 'archives': 0, 'unreadable': 0}
    found = []
    for parent in parents:
        parent = Path(parent)
        stack = [(parent, 0)]
        while stack:
            folder, depth = stack.pop()
            hit = detect(folder)
            if hit:
                found.append((parent, folder, hit[0], hit[1]))
                continue
            try:
                entries = sorted(os.scandir(folder), key=lambda e: e.name, reverse=True)
            except OSError:
                stats['unreadable'] += 1
                continue
            subdirs = []
            for e in entries:
                try:
                    if e.is_file(follow_symlinks=False):
                        if e.name.lower().endswith(ARCHIVES):
                            stats['archives'] += 1
                    elif e.is_dir(follow_symlinks=False) and not _is_link(e) and e.name.lower() not in SKIP_DIRS:
                        subdirs.append(Path(e.path))
                except OSError:
                    stats['unreadable'] += 1
            if subdirs and depth >= max_depth:
                stats['depthLimited'] += 1
                continue
            stack.extend((d, depth + 1) for d in subdirs)
    return found, stats


def _read_json(path):
    try:
        return json.loads(Path(path).read_text(encoding='utf-8-sig'))
    except (OSError, ValueError):
        return None


def _du(folder, skip=()):
    size = files = 0
    stack = [Path(folder)]
    while stack:
        try:
            with os.scandir(stack.pop()) as it:
                for e in it:
                    try:
                        if e.is_file(follow_symlinks=False):
                            size += e.stat(follow_symlinks=False).st_size
                            files += 1
                        elif e.is_dir(follow_symlinks=False) and not _is_link(e) and e.name.lower() not in skip:
                            stack.append(Path(e.path))
                    except OSError:
                        pass
        except OSError:
            pass
    return size, files


def guess_language(system):
    """'ja', 'zh', 'ko', 'en' or '' from System.json (its locale, else the characters of its texts)."""
    if not isinstance(system, dict):
        return ''
    locale = str(system.get('locale') or '')
    if locale:
        return re.split(r'[_-]', locale)[0].lower()
    texts = [str(system.get('gameTitle') or '')]
    terms = system.get('terms') or {}
    if isinstance(terms, dict):
        for v in (terms.get('messages') or {}).values():
            texts.append(str(v))
        for v in (terms.get('commands') or []):
            texts.append(str(v or ''))
    text = ''.join(texts)
    if re.search(r'[぀-ヿ]', text):
        return 'ja'
    if re.search(r'[가-힯]', text):
        return 'ko'
    if re.search(r'[一-鿿]', text):
        return 'zh'
    if re.search(r'[A-Za-z]', text):
        return 'en'
    return ''


def plugin_names(content):
    """Names of the plugins switched on in js/plugins.js."""
    try:
        text = (Path(content) / 'js' / 'plugins.js').read_text(encoding='utf-8-sig', errors='replace')
    except OSError:
        return []
    m = re.search(r'\$plugins\s*=\s*(\[.*\])\s*;?', text, re.S)
    try:
        items = json.loads(m.group(1)) if m else []
    except ValueError:
        # plugins.js is JavaScript, not always strict JSON: names and status by pattern then
        items = [{'name': n, 'status': s == 'true'} for n, s in
                 re.findall(r'"name"\s*:\s*"([^"]+)"\s*,\s*"status"\s*:\s*(true|false)', text)]
    return [str(p.get('name')) for p in items if isinstance(p, dict) and p.get('status') and p.get('name')]


def pc_only_plugins(content):
    """[{plugin, uses: [...], guarded}] for switched-on plugins using require / nw. / process. (PC-only
    features). guarded: the plugin checks for NW.js (or similar) first, so it should also run in a browser."""
    out = []
    for name in plugin_names(content):
        if '/' in name or '\\' in name or '..' in name:
            continue
        try:
            text = (Path(content) / 'js' / 'plugins' / f'{name}.js').read_text(encoding='utf-8', errors='replace')
        except OSError:
            continue
        uses = [k for k, rx in PC_ONLY.items() if rx.search(text)]
        if uses:
            out.append({'plugin': name, 'uses': uses, 'guarded': bool(GUARD.search(text))})
    return out


def screen_size(engine, content, system):
    if engine == 'MZ' and isinstance(system, dict):
        adv = system.get('advanced') or {}
        try:
            return [int(adv.get('screenWidth') or 816), int(adv.get('screenHeight') or 624)]
        except (TypeError, ValueError):
            return [816, 624]
    try:
        text = (Path(content) / 'js' / 'plugins.js').read_text(encoding='utf-8-sig', errors='replace')
    except OSError:
        text = ''
    w = re.search(r'"Screen ?Width"\s*:\s*"(\d{3,4})"', text, re.I)
    h = re.search(r'"Screen ?Height"\s*:\s*"(\d{3,4})"', text, re.I)
    return [int(w.group(1)) if w else 816, int(h.group(1)) if h else 624]


def audio_kinds(content):
    counts = {'ogg': 0, 'm4a': 0, 'rpgmvo': 0, 'rpgmvm': 0, 'ogg_': 0, 'm4a_': 0}
    for f in (Path(content) / 'audio').rglob('*'):
        ext = f.suffix.lower().lstrip('.')
        if ext in counts:
            counts[ext] += 1
    # MV encrypted: .rpgmvo = ogg, .rpgmvm = m4a; MZ encrypted: .ogg_ / .m4a_
    return {'ogg': counts['ogg'] + counts['rpgmvo'] + counts['ogg_'], 'm4a': counts['m4a'] + counts['rpgmvm'] + counts['m4a_']}


def save_dirs(root, content):
    """Where the PC version keeps its saves (NW.js: next to index.html, else the game folder)."""
    return [d for d in dict.fromkeys([Path(content) / 'save', Path(root) / 'save']) if d.is_dir()]


def describe(parent, root, engine, content):
    root, content = Path(root), Path(content)
    system = _read_json(content / 'data' / 'System.json')
    pkg = _read_json(root / 'package.json') or _read_json(content / 'package.json') or {}
    title = ''
    if isinstance(system, dict):
        title = str(system.get('gameTitle') or '').strip()
    if not title and isinstance(pkg.get('window'), dict):
        title = str(pkg['window'].get('title') or '').strip()
    title = title or root.name
    size, files = _du(root)
    csize, cfiles = _du(content, skip={'save'})  # copies with other saves are the same game
    newest = 0
    for f in [content / 'js' / 'plugins.js', *(content / 'data').glob('*.json')]:
        try:
            newest = max(newest, f.stat().st_mtime)
        except OSError:
            pass
    pc_only = pc_only_plugins(content)
    ext = SAVE_EXT[engine]
    saves = sorted({f.name for d in save_dirs(root, content) for f in d.glob(f'*{ext}')})
    sys_bytes = b''
    try:
        sys_bytes = (content / 'data' / 'System.json').read_bytes()
    except OSError:
        pass
    fingerprint = hashlib.sha1(engine.encode() + sys_bytes + f'|{cfiles}|{csize}'.encode()).hexdigest()
    try:
        rel = root.relative_to(parent).as_posix()
    except ValueError:
        rel = root.name
    return {
        'id': game_id(root), 'title': title, 'engine': engine,
        'parent': Path(parent).as_posix(), 'relPath': rel, 'path': root.as_posix(), 'content': content.as_posix(),
        'size': size, 'files': files, 'contentSize': csize, 'contentFiles': cfiles,
        'screen': screen_size(engine, content, system), 'language': guess_language(system),
        'updated': time.strftime('%Y-%m-%d', time.localtime(newest)) if newest else '',
        'encrypted': bool(isinstance(system, dict) and (system.get('hasEncryptedImages') or system.get('hasEncryptedAudio'))),
        'audio': audio_kinds(content), 'pcOnly': pc_only,
        # 要確認: a plugin needs the PC (Node.js / NW.js) without checking first, or no System.json
        'check': any(not p['guarded'] for p in pc_only) or not isinstance(system, dict),
        'saves': saves, 'fingerprint': fingerprint,
    }


def stamp(content):
    """Changes when the game is updated (its database or plugin list): cached data is reused until then."""
    out = []
    for f in (Path(content) / 'data' / 'System.json', Path(content) / 'js' / 'plugins.js', Path(content) / 'index.html'):
        try:
            st = f.stat()
            out.append(f'{st.st_size}:{int(st.st_mtime)}')
        except OSError:
            out.append('-')
    return '|'.join(out)


def scan(parents, max_depth=MAX_DEPTH, cache=None):
    """{'games': [...], 'stats': {...}}: one entry per game, identical copies merged ('copies').
    cache: an earlier result; its entries are reused for game folders that did not change."""
    t0 = time.time()
    found, stats = walk(parents, max_depth)
    old = {g['path']: g for g in (cache or {}).get('games', [])} if (cache or {}).get('version') == SCAN_VERSION else {}
    games, by_print = [], {}
    merged = reused = 0
    for parent, root, engine, content in sorted(found, key=lambda f: str(f[1]).lower()):
        try:
            key, now = Path(root).as_posix(), stamp(content)
            prev = old.get(key)
            if prev and prev.get('stamp') == now and prev.get('engine') == engine and prev.get('parent') == Path(parent).as_posix():
                g = {k: v for k, v in prev.items() if k != 'copies'}
                reused += 1
            else:
                g = describe(parent, root, engine, content)
                g['stamp'] = now
        except OSError:
            stats['unreadable'] += 1
            continue
        first = by_print.get(g['fingerprint'])
        if first:
            first.setdefault('copies', []).append(g['path'])
            merged += 1
            continue
        by_print[g['fingerprint']] = g
        games.append(g)
    stats.update({'MZ': sum(g['engine'] == 'MZ' for g in games), 'MV': sum(g['engine'] == 'MV' for g in games),
                  'merged': merged, 'found': len(found), 'reused': reused, 'seconds': round(time.time() - t0, 1),
                  'scannedAt': time.strftime('%Y-%m-%d %H:%M:%S')})
    return {'version': SCAN_VERSION, 'games': games, 'stats': stats}


# ---------------------------------------------------------------- automatic tags
LANGUAGES = {'ja': '日本語', 'en': '英語', 'zh': '中国語', 'ko': '韓国語'}
LIGHT_BYTES = 600 * 1024 * 1024    # 軽い: up to 600 MB (about the lightest quarter of the games)
HEAVY_BYTES = 1536 * 1024 * 1024   # 重い: from 1.5 GB (about the heaviest quarter)
TAG_GROUPS = ('engine', 'run', 'lang', 'screen', 'size', 'place', 'source')
RUN_LABELS = {'ok': '遊べる', 'check': '要確認', 'fail': '非対応'}


def source_of(rel_path):
    """入手 from the folder names: 無料 / 購入 / 不明."""
    parts = [p.lower() for p in re.split(r'[\\/]', str(rel_path or ''))]
    if any('無料' in p or 'free' == p for p in parts):
        return '無料'
    if any(k in p for p in parts for k in ('買ったやつ', '購入', '買った', 'purchased')):
        return '購入'
    return '不明'


def screen_of(screen):
    try:
        w, h = int(screen[0]), int(screen[1])
    except (TypeError, ValueError, IndexError):
        return '標準'
    if h > w:
        return '縦長'
    return 'ワイド' if w / h >= 1.6 else '標準'


def size_of(size):
    if not size:
        return '不明'
    return '軽い' if size <= LIGHT_BYTES else '重い' if size >= HEAVY_BYTES else '普通'


def run_of(game, smoke=None):
    """動作: the launch test (lan-play-smoke.mjs); a game needing the PC without checking first is 要確認."""
    status = (smoke or {}).get('status')
    if status == 'fail':
        return '非対応'
    if status == 'check' or (status == 'ok' and game.get('check')):
        return '要確認'
    if status == 'ok':
        return '遊べる'
    return '未テスト'


def auto_tags(game, smoke=None, roots=()):
    """{group: value} for the filters of the app (group names in TAG_GROUPS)."""
    place = Path(str(game.get('parent') or '')).name
    if not place:
        path = os.path.normcase(str(game.get('path') or ''))
        place = next((Path(r).name for r in roots if path.startswith(os.path.normcase(str(r)) + os.sep)), 'その他')
    return {
        'engine': game.get('engine') or 'MZ',
        'run': run_of(game, smoke),
        'lang': LANGUAGES.get(game.get('language') or '', 'その他' if game.get('language') else '不明'),
        'screen': screen_of(game.get('screen')),
        'size': size_of(game.get('size')),
        'place': place,
        'source': source_of(game.get('relPath') or game.get('path')),
    }


if __name__ == '__main__':
    if len(sys.argv) < 2:
        raise SystemExit(__doc__)
    result = scan(sys.argv[1:])
    print(json.dumps(result['stats'], ensure_ascii=False))
    for g in result['games']:
        flag = ' 要確認' if g['check'] else ''
        print(f"{g['engine']} {g['id']} {g['language'] or '-':2} {g['screen'][0]}x{g['screen'][1]} "
              f"{g['size'] // 1048576:5d}MB ogg{g['audio']['ogg']}/m4a{g['audio']['m4a']}{flag} {g['parent']}/{g['relPath']}")
