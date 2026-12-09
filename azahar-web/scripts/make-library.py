#!/usr/bin/env python3
"""Split one of your own decrypted game files into a private-library item for the Cloudflare gate.

Writes, below OUT_DIR (the deployment's public/library folder, never the git repository):
  <id>/manifest.json   file name, size, SHA-256 of the whole file and of every part
  <id>/NNNN.bin        parts of at most 24 MiB (Workers static assets allow 25 MiB per file)
  index.json           list of every item in OUT_DIR (rebuilt from the manifests)
<id> is random, so paths reveal nothing about the game. The source file is only read.
Every part is hashed while written and read back afterwards; the whole-file hash is compared
with a second, independent read of the source.

usage:
  make-library.py add SOURCE_FILE "TITLE" OUT_DIR       split SOURCE_FILE into a new item
  make-library.py verify OUT_DIR                        re-hash every part against its manifest
  make-library.py index OUT_DIR                         rebuild index.json only
Nothing is uploaded by this script."""
import hashlib
import json
import os
import secrets
import sys
from pathlib import Path

PART = 24 * 1024 * 1024
READ = 4 * 1024 * 1024
LIMIT = 25 * 1024 * 1024


def sha256_file(path, offset=0, length=None):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        f.seek(offset)
        left = os.path.getsize(path) - offset if length is None else length
        while left > 0:
            block = f.read(min(READ, left))
            if not block:
                raise IOError(f'short read: {path}')
            h.update(block)
            left -= len(block)
    return h.hexdigest()


def rebuild_index(out):
    items = []
    for manifest in sorted(out.glob('*/manifest.json')):
        m = json.loads(manifest.read_text(encoding='utf8'))
        item = {k: m[k] for k in ('id', 'title', 'fileName', 'size', 'sha256', 'partSize')} | {'parts': len(m['parts'])}
        if m.get('kind'):
            item['kind'] = m['kind']  # e.g. "rpgmz" (make-rpgmz-package.py); absent for 3DS games
        items.append(item)
    (out / 'index.json').write_text(json.dumps({'version': 1, 'items': items}, ensure_ascii=False, indent=1) + '\n', encoding='utf8')
    return items


def add(source, title, out, kind=None, extra=None):
    source = Path(source)
    size = source.stat().st_size
    if size <= 0:
        raise SystemExit('empty source')
    out.mkdir(parents=True, exist_ok=True)
    for manifest in out.glob('*/manifest.json'):
        m = json.loads(manifest.read_text(encoding='utf8'))
        if m['fileName'] == source.name and m['size'] == size:
            raise SystemExit(f'already in the library as {m["id"]} (use verify)')
    item_id = secrets.token_hex(8)
    item = out / item_id
    item.mkdir()
    whole = hashlib.sha256()
    parts = []
    with open(source, 'rb') as src:
        n = 0
        while True:
            data = src.read(PART)
            if not data:
                break
            whole.update(data)
            name = f'{n:04d}.bin'
            path = item / name
            with open(path, 'xb') as f:
                f.write(data)
            digest = hashlib.sha256(data).hexdigest()
            if sha256_file(path) != digest:
                raise SystemExit(f'read-back mismatch: {path}')
            parts.append({'name': name, 'offset': n * PART, 'size': len(data), 'sha256': digest})
            n += 1
            print(f'  part {n}/{-(-size // PART)}', end='\r', flush=True)
    print()
    total = whole.hexdigest()
    if sum(p['size'] for p in parts) != size:
        raise SystemExit('size mismatch')
    if sha256_file(source) != total:
        raise SystemExit('source changed while splitting')
    manifest = {'version': 1, 'id': item_id, 'title': title, 'fileName': source.name, 'size': size,
                'sha256': total, 'partSize': PART, 'parts': parts}
    if kind:
        manifest['kind'] = kind
        manifest.update(extra or {})
    (item / 'manifest.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=1) + '\n', encoding='utf8')
    rebuild_index(out)
    print(json.dumps({'id': item_id, 'parts': len(parts), 'size': size, 'sha256': total}))


def verify(out):
    bad = 0
    for manifest in sorted(out.glob('*/manifest.json')):
        m = json.loads(manifest.read_text(encoding='utf8'))
        whole = hashlib.sha256()
        for p in m['parts']:
            path = manifest.parent / p['name']
            data = path.read_bytes()
            if len(data) != p['size'] or len(data) > LIMIT or hashlib.sha256(data).hexdigest() != p['sha256']:
                print(f'BAD {m["id"]}/{p["name"]}')
                bad += 1
            whole.update(data)
        ok = whole.hexdigest() == m['sha256']
        bad += not ok
        print(f'{m["id"]} {m["fileName"]} parts={len(m["parts"])} whole_sha256_ok={ok}')
    extra = [p for p in out.rglob('*') if p.is_file() and p.name != 'index.json' and p.suffix not in {'.bin', '.json'}]
    if extra:
        print(f'unexpected files: {extra}')
        bad += 1
    raise SystemExit(1 if bad else 0)


def main(argv):
    if len(argv) == 5 and argv[1] == 'add':
        add(argv[2], argv[3], Path(argv[4]))
    elif len(argv) == 3 and argv[1] == 'verify':
        verify(Path(argv[2]))
    elif len(argv) == 3 and argv[1] == 'index':
        print(json.dumps(rebuild_index(Path(argv[2])), ensure_ascii=False))
    else:
        raise SystemExit(__doc__)


if __name__ == '__main__':
    main(sys.argv)
