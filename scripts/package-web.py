"""Package license notices and pinned source provenance; never package game data."""
import hashlib
import json
import shutil
import subprocess
from pathlib import Path

root = Path(__file__).resolve().parents[1]
dist = root / 'azahar-web/dist'
engine = root / 'third_party/azahar-full'
notices = dist / 'licenses'
notices.mkdir(parents=True, exist_ok=True)
for name in ('LICENSE', 'CREDITS.md'):
    shutil.copy2(root / name, notices / name)
copied = []
for path in engine.rglob('*'):
    if not path.is_file() or '.git' in path.parts:
        continue
    if path.name.lower().startswith(('license', 'copying', 'copyright', 'notice')):
        relative = path.relative_to(engine)
        destination = notices / 'azahar' / relative
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(path, destination)
        copied.append(str(relative))
def git(*args, cwd=root):
    return subprocess.check_output(['git', *args], cwd=cwd, text=True).strip()
record = {
    'source': 'https://github.com/Argon0180/3ds-web',
    'frontend_commit': git('rev-parse', 'HEAD'),
    'azahar_commit': git('rev-parse', 'HEAD', cwd=engine),
    'azahar_patch_sha256': hashlib.sha256((root / 'azahar-web/patches/azahar.patch').read_bytes()).hexdigest(),
    'submodules': git('submodule', 'status', '--recursive', cwd=engine).splitlines(),
    'emscripten': '6.0.0',
    'license_notice_files': len(copied),
    'games_included': False,
    'iphone_device_tested': False,
}
(dist / 'SOURCE.json').write_text(json.dumps(record, indent=2) + '\n', encoding='utf-8')
(dist / 'SOURCE.txt').write_text(f"Complete corresponding source: {record['source']}/tree/{record['frontend_commit']}\nPinned engine and patches: scripts/fetch-azahar-full.sh and azahar-web/patches/\nThird-party revisions: SOURCE.json\n", encoding='utf-8')
for path in dist.rglob('*'):
    if path.suffix.lower() in {'.3ds', '.3dsx', '.cci', '.cxi', '.cia', '.app', '.elf'}:
        raise RuntimeError(f'Unexpected game data in publication: {path}')
print(json.dumps(record, indent=2))

# Static Assets Free plan upload gates and offline precache manifest.
files=[p for p in dist.rglob('*') if p.is_file()]
if len(files)>19000: raise RuntimeError('Static asset count exceeds safety margin')
for p in files:
    if p.stat().st_size>25*1024*1024: raise RuntimeError(f'Cloudflare asset exceeds 25 MiB: {p}')
sw=dist/'offline-sw.js'
sw.write_text(sw.read_text().replace('__BUILD_VERSION__',record['frontend_commit']),encoding='utf8')
assets=[p.name for p in dist.iterdir() if p.is_file() and p.suffix in {'.html','.js','.css','.wasm'} and p.name!='offline-sw.js']
(dist/'offline-assets.json').write_text(json.dumps(assets),encoding='utf8')
