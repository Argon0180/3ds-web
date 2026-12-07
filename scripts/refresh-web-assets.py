"""Refresh JS-only fixes over a verified CI core, recording both source revisions."""
import argparse,hashlib,json,shutil,subprocess
from pathlib import Path
parser=argparse.ArgumentParser();parser.add_argument('dist',type=Path);parser.add_argument('core_commit');args=parser.parse_args()
root=Path(__file__).resolve().parents[1]
def git(*a):return subprocess.check_output(['git',*a],cwd=root,text=True).strip()
changes=git('diff','--name-only',args.core_commit,'HEAD').splitlines()
if any(not (p.startswith(('azahar-web/web/','docs/')) or p=='scripts/refresh-web-assets.py') for p in changes):raise RuntimeError('Core/build inputs changed; rebuild WASM instead')
dist=args.dist.resolve();record=json.loads((dist/'SOURCE.json').read_text())
if record['frontend_commit']!=args.core_commit:raise RuntimeError('Artifact source mismatch')
for p in (root/'azahar-web/web').iterdir():
    if p.is_file():shutil.copy2(p,dist/p.name)
commit=git('rev-parse','HEAD');record['compiled_core_commit']=args.core_commit;record['frontend_commit']=commit
(dist/'SOURCE.json').write_text(json.dumps(record,indent=2)+'\n',encoding='utf8')
(dist/'SOURCE.txt').write_text(f"Frontend source: https://github.com/Argon0180/3ds-web/tree/{commit}\nCompiled core source: https://github.com/Argon0180/3ds-web/tree/{args.core_commit}\nEngine and dependency pins: SOURCE.json and azahar-web/scripts/fetch-azahar-full.sh\n",encoding='utf8')
sw=dist/'offline-sw.js';sw.write_text(sw.read_text(encoding='utf8').replace('__BUILD_VERSION__',commit),encoding='utf8')
assets=[p.name for p in dist.iterdir() if p.is_file() and p.suffix in {'.html','.js','.css','.wasm'} and p.name!='offline-sw.js']
(dist/'offline-assets.json').write_text(json.dumps(assets),encoding='utf8')
files=[p for p in dist.rglob('*') if p.is_file()]
if len(files)>19000 or any(p.stat().st_size>25*1024*1024 for p in files):raise RuntimeError('Cloudflare static asset gate failed')
if any(p.suffix.lower() in {'.cia','.3ds','.3dsx','.cci','.cxi','.elf'} for p in files):raise RuntimeError('Unexpected game data')
print(json.dumps({'files':len(files),'largest_bytes':max(p.stat().st_size for p in files),'core_commit':args.core_commit,'frontend_commit':commit},indent=2))
