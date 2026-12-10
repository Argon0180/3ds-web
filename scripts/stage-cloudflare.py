#!/usr/bin/env python3
"""Stage a Cloudflare deployment: web app (JS-only refresh over a verified CI core), version stamps,
the private-library gate Worker and, optionally, the private library parts.

usage: stage-cloudflare.py DEPLOY_DIR CORE_COMMIT [LIBRARY_DIR]

DEPLOY_DIR/public is the currently deployed asset folder (its core files and licenses are reused).
Writes DEPLOY_DIR/stage-<commit>/ with public/, library-worker.js and wrangler.jsonc; nothing is
deployed and nothing outside the new folder is changed. LIBRARY_DIR (made by make-library.py) is
hard-linked into public/library when given. Every asset URL gets ?v=<commit>, which the offline
service worker uses to keep serving an older page its own files during an update.

run_worker_first is ["/*", "!/<file>", ...]: only the listed public web-app files (exact paths, no
wildcards) skip the Worker; everything else, the library included, runs the authentication gate."""
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / 'azahar-web' / 'web'
FORBIDDEN = {'.cia', '.3ds', '.3dsx', '.cci', '.cxi', '.elf', '.sav', '.zip', '.key', '.pem', '.env'}
SECRET_NAMES = re.compile(r'(seeddb|aes_keys|boot9|boot11|nand|movable|otp|secret|passphrase|\.dev\.vars)', re.I)


def git(*a):
    return subprocess.check_output(['git', *a], cwd=ROOT, text=True).strip()


def main(deploy, core, library=None):
    deploy = Path(deploy).resolve()
    if git('status', '--porcelain', '--', 'azahar-web/web', 'cloudflare', 'scripts'):
        raise SystemExit('commit the web, cloudflare and scripts changes first')
    allowed = lambda p: p.startswith(('azahar-web/web/', 'azahar-web/tests/', 'docs/', 'cloudflare/', 'scripts/')) or \
        p in {'azahar-web/scripts/make-save-zip.py', 'azahar-web/scripts/make-library.py',
                                                  'azahar-web/scripts/make-rpgmz-package.py',
                                                  'azahar-web/scripts/lan-play-server.py', 'azahar-web/scripts/lan-play-server.cmd',
                                                  'azahar-web/scripts/rpgmaker_scan.py', 'azahar-web/scripts/lan-play-smoke.mjs'}
    bad = [p for p in git('diff', '--name-only', core, 'HEAD').splitlines() if not allowed(p)]
    if bad:
        raise SystemExit(f'core/build inputs changed since {core}, rebuild WASM instead: {bad}')
    commit = git('rev-parse', 'HEAD')
    src = deploy / 'public'
    record = json.loads((src / 'SOURCE.json').read_text(encoding='utf8'))
    if record.get('compiled_core_commit') != core:
        raise SystemExit('deployed core does not match CORE_COMMIT')
    stage = deploy / f'stage-{commit[:12]}'
    if stage.exists():
        raise SystemExit(f'{stage} exists')
    dist = stage / 'public'
    shutil.copytree(src, dist, ignore=shutil.ignore_patterns('library'))
    for p in WEB.iterdir():
        if p.is_file():
            shutil.copy2(p, dist / p.name)
    # Version stamps.
    for p in dist.iterdir():
        if p.suffix not in {'.js', '.html'} or p.name == 'gaemboy3ds.js':
            continue
        text = p.read_text(encoding='utf8')
        text = re.sub(r"\?v=26(?=['\"`])", f'?v={commit}', text)
        text = text.replace("const ASSET_VERSION = '26';", f"const ASSET_VERSION = '{commit}';")
        text = text.replace("version: '26' });", f"version: '{commit}' }});")
        text = text.replace('__BUILD_VERSION__', commit)
        if re.search(r"v=26\b|'26'|__BUILD_VERSION__", text) and p.name != 'gaemboy3ds-cloud.js':
            raise SystemExit(f'unstamped version in {p.name}')
        p.write_text(text, encoding='utf8')
    record['frontend_commit'] = commit
    (dist / 'SOURCE.json').write_text(json.dumps(record, indent=2) + '\n', encoding='utf8')
    (dist / 'SOURCE.txt').write_text(
        f'Frontend source: https://github.com/Argon0180/3ds-web/tree/{commit}\n'
        f'Compiled core source: https://github.com/Argon0180/3ds-web/tree/{core}\n'
        'Engine and dependency pins: SOURCE.json and azahar-web/scripts/fetch-azahar-full.sh\n'
        'Private-library gate: cloudflare/library-worker.js\n', encoding='utf8')
    top = sorted(p.name for p in dist.iterdir() if p.is_file())
    offline = [n for n in top if Path(n).suffix in {'.html', '.js', '.css', '.wasm'} and n not in {'offline-sw.js', 'coi-sw.js'}]
    (dist / 'offline-assets.json').write_text(json.dumps(offline), encoding='utf8')
    top = sorted(p.name for p in dist.iterdir() if p.is_file())
    # Gates on the public part.
    files = [p for p in dist.rglob('*') if p.is_file()]
    for p in files:
        if p.suffix.lower() in FORBIDDEN or p.suffix.lower() == '.bin' or SECRET_NAMES.search(p.name):
            raise SystemExit(f'unexpected file in public assets: {p}')
    if any(re.search(r'^(library|auth)$', n, re.I) for n in os.listdir(dist)):
        raise SystemExit('reserved name in public assets')
    # Private library (hard links: no second copy of the data on disk).
    parts = 0
    if library:
        library = Path(library).resolve()
        target = dist / 'library'
        for p in sorted(library.rglob('*')):
            rel = p.relative_to(library)
            if p.is_dir():
                (target / rel).mkdir(parents=True, exist_ok=True)
                continue
            if p.suffix not in {'.bin', '.json'} or not re.fullmatch(r'[a-z0-9_-]+', p.stem):
                raise SystemExit(f'unexpected library file {p}')
            if p.stat().st_size > 25 * 1024 * 1024:
                raise SystemExit(f'library part too large {p}')
            (target / rel).parent.mkdir(parents=True, exist_ok=True)
            try:
                os.link(p, target / rel)
            except OSError:
                shutil.copy2(p, target / rel)
            parts += p.suffix == '.bin'
    all_files = [p for p in dist.rglob('*') if p.is_file()]
    if len(all_files) > 19000 or any(p.stat().st_size > 25 * 1024 * 1024 for p in all_files):
        raise SystemExit('Cloudflare static asset gate failed')
    shutil.copy2(ROOT / 'cloudflare' / 'library-worker.js', stage / 'library-worker.js')
    exempt = ['/'] + [f'/{n}' for n in top]
    if len(exempt) + 1 > 100:
        raise SystemExit('too many run_worker_first entries')
    config = {
        'name': '3ds-web',
        'main': 'library-worker.js',
        'compatibility_date': '2026-12-08',
        'workers_dev': True,
        'preview_urls': False,
        'assets': {'directory': './public', 'binding': 'ASSETS',
                   'run_worker_first': ['/*'] + [f'!{p}' for p in exempt]},
    }
    (stage / 'wrangler.jsonc').write_text(
        '// Generated by scripts/stage-cloudflare.py. Workers Free, static assets + library gate; no D1/KV/R2.\n'
        + json.dumps(config, indent=2) + '\n', encoding='utf8')
    print(json.dumps({'stage': str(stage), 'public_files': len(files), 'library_parts': parts,
                      'bytes': sum(p.stat().st_size for p in all_files), 'exempt': len(exempt), 'commit': commit}))


if __name__ == '__main__':
    if len(sys.argv) not in (3, 4):
        raise SystemExit(__doc__)
    main(*sys.argv[1:])
