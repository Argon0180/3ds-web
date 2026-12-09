#!/usr/bin/env python3
"""Build a save-restore ZIP for the web app from a Checkpoint backup folder.

The app's "通常セーブZIPを復元" accepts only an uncompressed (stored) ZIP32 whose entry names are
paths relative to its save root. Azahar keeps a title's save archive at
  Azahar/sdmc/Nintendo 3DS/<32 zeros>/<32 zeros>/title/<high 8 hex>/<low 8 hex>/data/00000001/
so every file of the Checkpoint folder (the save archive root) is placed below that directory.

The ZIP does not contain 00000001.metadata (the format info the game writes when it first creates
its save). Boot the game once in the app before restoring, so the game formats its own save first.

usage:
  make-save-zip.py TITLE_ID CHECKPOINT_FOLDER OUTPUT.zip
  make-save-zip.py --inspect EXPORTED.zip [TITLE_ID]   list save entries in a ZIP exported by the app
Nothing is uploaded; the ZIP is written locally only."""
import os
import sys
import zipfile

LIMIT = 32 * 1024 * 1024
ZEROS = '0' * 32


def save_dir(title_id):
    text = title_id.strip().lower().removeprefix('0x')
    if len(text) != 16 or any(c not in '0123456789abcdef' for c in text):
        raise SystemExit(f'title ID must be 16 hex digits: {title_id}')
    return f'Azahar/sdmc/Nintendo 3DS/{ZEROS}/{ZEROS}/title/{text[:8]}/{text[8:]}/data/00000001'


def build(title_id, folder, output):
    base = save_dir(title_id)
    if not os.path.isdir(folder):
        raise SystemExit(f'not a folder: {folder}')
    files = []
    for root, dirs, names in os.walk(folder):
        dirs.sort()
        for name in sorted(names):
            path = os.path.join(root, name)
            if os.path.islink(path):
                raise SystemExit(f'links are not supported: {path}')
            rel = os.path.relpath(path, folder).replace(os.sep, '/')
            files.append((f'{base}/{rel}', path))
    if not files:
        raise SystemExit('the folder has no files')
    total = sum(os.path.getsize(p) for _, p in files)
    if total > LIMIT - 1024 * 1024:
        raise SystemExit(f'save files total {total} bytes: over the 32MB restore limit')
    if os.path.exists(output):
        raise SystemExit(f'refusing to overwrite: {output}')
    with zipfile.ZipFile(output, 'x', compression=zipfile.ZIP_STORED) as archive:
        for name, path in files:
            with open(path, 'rb') as f:
                data = f.read()
            info = zipfile.ZipInfo(name, date_time=(2020, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_STORED
            archive.writestr(info, data)
    if os.path.getsize(output) > LIMIT:
        os.remove(output)
        raise SystemExit('ZIP is over 32MB; removed')
    print(f'wrote {output}: {len(files)} file(s), {total} bytes of save data')
    for name, path in files:
        print(f'  {name}  ({os.path.getsize(path)} bytes)')


def inspect(path, title_id=None):
    prefix = save_dir(title_id).rsplit('/', 1)[0] if title_id else None
    with zipfile.ZipFile(path) as archive:
        for info in archive.infolist():
            if '/title/' not in info.filename:
                continue
            if prefix and not info.filename.startswith(prefix):
                continue
            print(f'{info.file_size:>10}  {info.filename}')
    if prefix:
        names = zipfile.ZipFile(path).namelist()
        meta = f'{prefix}/00000001.metadata'
        print('metadata present:' if meta in names else 'metadata MISSING:', meta)


def main(argv):
    if len(argv) >= 2 and argv[0] == '--inspect':
        inspect(argv[1], argv[2] if len(argv) > 2 else None)
    elif len(argv) == 3:
        build(*argv)
    else:
        raise SystemExit(__doc__)


if __name__ == '__main__':
    main(sys.argv[1:])
