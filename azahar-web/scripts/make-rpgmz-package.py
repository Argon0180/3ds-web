#!/usr/bin/env python3
"""Pack the browser part of an RPG Maker MZ (or MV) game you own into one private-library item.

The game folder is only read. Only the files the browser needs are packed (index.html and the
folders audio, css, data, effects, fonts, icon, img, js, movies); the NW.js runtime (Game.exe,
*.dll, *.pak, locales, swiftshader, ...), save/ and logs are left out. Encrypted assets (.png_,
.ogg_) are packed as they are: the game decrypts them itself.

Archive layout (little endian), read by gaemboy3ds-rpgmz.js on the device:
  b'RPGMZPK1'  u32 header length N  header (UTF-8 JSON, N bytes)  file data...
  header = {"version": 1, "title": ..., "gameId": ..., "engine": "MZ" | "MV", "files": [[path, offset, size], ...]}
  offset counts from the first byte after the header; path is the relative POSIX path.
  MV: the content of www/ (the NW.js layout) or of the folder is packed as the top of the archive;
  its gameId is made from the folder's path. Only "pack" accepts MV for now: the device side plays
  MV games of the PC (lan-play-server.py), not yet downloaded ones, so MV is not added to the library.

The archive is written to WORK_DIR and then split by make-library.py into parts of 24 MiB below
LIBRARY_DIR with "kind": "rpgmz" in its manifest and in index.json. Nothing is uploaded.

usage:
  make-rpgmz-package.py GAME_DIR "TITLE" WORK_DIR LIBRARY_DIR   pack and add to the library
  make-rpgmz-package.py pack GAME_DIR "TITLE" ARCHIVE_FILE        only write the archive"""
import importlib.util
import json
import os
import struct
import sys
import unicodedata
from pathlib import Path

MAGIC = b'RPGMZPK1'
DIRS = ('audio', 'css', 'data', 'effects', 'fonts', 'icon', 'img', 'js', 'movies')
TOP_FILES = ('index.html',)
# Plugins of a browser build must not need Node.js / NW.js.
NODE_ONLY = ('require(', 'process.', 'nw.')


def load_library():
    spec = importlib.util.spec_from_file_location('make_library', Path(__file__).with_name('make-library.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def load_scan():
    spec = importlib.util.spec_from_file_location('rpgmaker_scan', Path(__file__).with_name('rpgmaker_scan.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def content_of(game):
    """(engine, folder whose files are packed): MZ the game folder, MV its www folder (or the folder)."""
    hit = load_scan().detect(game)
    if not hit:
        raise SystemExit('not an RPG Maker MZ / MV game folder (js/rmmz_core.js or js/rpg_core.js, and index.html needed)')
    return hit


def collect(game):
    game = content_of(game)[1]
    files = [game / name for name in TOP_FILES]
    for name in DIRS:
        root = game / name
        if root.is_dir():
            files += sorted(p for p in root.rglob('*') if p.is_file())
    entries = []
    seen = set()
    for p in files:
        rel = unicodedata.normalize('NFC', p.relative_to(game).as_posix())
        if rel.lower() in seen:
            raise SystemExit(f'two files differ only in case: {rel}')
        seen.add(rel.lower())
        entries.append((rel, p))
    left_out = sorted(p.relative_to(game).as_posix() for p in game.rglob('*')
                      if p.is_file() and p not in set(files))
    return entries, left_out


def check_plugins(game):
    warnings = []
    for p in sorted((content_of(game)[1] / 'js' / 'plugins').glob('*.js')):
        text = p.read_text(encoding='utf8', errors='replace')
        hits = [w for w in NODE_ONLY if w in text]
        if hits:
            warnings.append(f'{p.name}: {", ".join(hits)}')
    return warnings


def pack(game, title, archive):
    game = Path(game)
    engine, content = content_of(game)
    entries, left_out = collect(game)
    system = json.loads((content / 'data' / 'System.json').read_text(encoding='utf-8-sig'))
    game_id = system.get('advanced', {}).get('gameId') if engine == 'MZ' else load_scan().game_id(game)
    files, offset = [], 0
    for rel, p in entries:
        size = p.stat().st_size
        files.append([rel, offset, size])
        offset += size
    header = json.dumps({'version': 1, 'title': title, 'gameId': game_id, 'engine': engine,
                         'files': files}, ensure_ascii=False, separators=(',', ':')).encode('utf8')
    archive = Path(archive)
    archive.parent.mkdir(parents=True, exist_ok=True)
    with open(archive, 'xb') as out:
        out.write(MAGIC + struct.pack('<I', len(header)) + header)
        for (rel, p), (_, off, size) in zip(entries, files):
            data = p.read_bytes()
            if len(data) != size:
                raise SystemExit(f'{rel} changed while packing')
            out.write(data)
    total = archive.stat().st_size
    if total != len(MAGIC) + 4 + len(header) + offset:
        raise SystemExit('archive size mismatch')
    return {'archive': str(archive), 'engine': engine, 'files': len(files), 'bytes': total, 'left_out': left_out,
            'plugin_warnings': check_plugins(game)}


def read_archive(archive):
    """Returns (header, data_start); used by the tests and for a quick check."""
    with open(archive, 'rb') as f:
        if f.read(8) != MAGIC:
            raise ValueError('not an RPGMZPK1 archive')
        (n,) = struct.unpack('<I', f.read(4))
        return json.loads(f.read(n).decode('utf8')), 12 + n


def main(argv):
    if len(argv) == 5 and argv[1] == 'pack':
        report = pack(argv[2], argv[3], argv[4])
        print(json.dumps({k: v for k, v in report.items() if k != 'left_out'} | {'left_out': len(report['left_out'])},
                         ensure_ascii=False))
    elif len(argv) == 5:
        game, title, work, library = argv[1], argv[2], Path(argv[3]), Path(argv[4])
        if content_of(game)[0] != 'MZ':
            raise SystemExit('MV games are not added to the library yet (the device plays MV only from the PC); "pack" works')
        system = json.loads((Path(game) / 'data' / 'System.json').read_text(encoding='utf-8-sig'))
        archive = work / f'rpgmz-{system.get("advanced", {}).get("gameId", "game")}.rpgmzpack'
        if archive.exists():
            os.remove(archive)  # our own output from an earlier run, below WORK_DIR
        report = pack(game, title, archive)
        print(f'packed {report["files"]} files, {report["bytes"]} bytes; left out {len(report["left_out"])}: '
              + ', '.join(report['left_out'][:12]) + (' ...' if len(report['left_out']) > 12 else ''))
        for w in report['plugin_warnings']:
            print(f'warning: plugin may need NW.js: {w}')
        load_library().add(archive, title, library, kind='rpgmz', extra={'files': report['files']})
    else:
        raise SystemExit(__doc__)


if __name__ == '__main__':
    main(sys.argv)
