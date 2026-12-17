"""One-time data and gateway cutover. Only repair is used during routine Panoply releases."""
import base64
import datetime
import hashlib
import json
from pathlib import Path
import re
import shutil
import sqlite3
import subprocess
import sys
import urllib.error
import urllib.request
import zipfile

ROOT = Path(__file__).resolve().parent.parent
AZ = shutil.which('az')
RG = 'panoplyRg'


def az(*args):
    return subprocess.check_output([AZ, *args], text=True).strip()


def request(app, path, data=None, method=None, headers=None):
    token = az('account', 'get-access-token', '--query', 'accessToken', '-o', 'tsv')
    req = urllib.request.Request(f'https://{app}.scm.azurewebsites.net/api/{path}', data=data,
        method=method, headers={'Authorization': 'Bearer ' + token, **(headers or {})})
    with urllib.request.urlopen(req, timeout=180) as response:
        return response.read()


def command(app, source):
    encoded = base64.b64encode(source.encode()).decode()
    cmd = f'python3 -c "import base64;exec(base64.b64decode(\'{encoded}\'))"'
    result = json.loads(request(app, 'command', json.dumps({'command': cmd, 'dir': '/home'}).encode(),
        headers={'Content-Type': 'application/json'}))
    if result['ExitCode']:
        raise RuntimeError(result['Error'] or result['Output'])
    return result['Output'].strip()


def upload_zip(app, archive):
    payload = archive.read_bytes()
    for attempt in range(3):
        try:
            return request(app, 'zip/site/wwwroot/', payload, method='PUT', headers={'Content-Type': 'application/zip'})
        except urllib.error.HTTPError as error:
            if attempt == 2 or error.code not in (400, 409, 500, 502, 503, 504):
                raise
            print(f'ZIP upload returned {error.code}; retrying the same archive.', flush=True)


def share_dependencies():
    # Keep the platform-managed root node_modules intact. Make the persistent
    # server dependencies visible to the nested game's ESM resolver.
    result = command('panoply', """import os
root='/home/site/wwwroot'
shared=root+'/server/node_modules'
games=root+'/offline-games/server'
if not os.path.lexists(games+'/node_modules'):
    os.symlink('../../server/node_modules', games+'/node_modules')
for name in ('ws','better-sqlite3'):
    assert os.path.isfile(games+'/node_modules/'+name+'/package.json'), 'Missing Linux dependency: '+name
print('Game server dependencies verified.')
""")
    print(result)


def repair_deployment():
    """Repair an interrupted OneDeploy using byte-verified files and existing Linux dependencies."""
    stage = ROOT.parent / 'panoply' / '_deploy'
    package = json.loads((stage / 'server' / 'package.json').read_text())
    wanted = package['dependencies']
    installed = json.loads(command('panoply', "import json; from pathlib import Path; p=Path('/home/site/wwwroot/server/node_modules'); names=" + repr(list(wanted)) + "; print(json.dumps({n:json.loads((p/n/'package.json').read_text())['version'] for n in names}))"))
    for name, constraint in wanted.items():
        match = re.fullmatch(r'\^(\d+)\.(\d+)\.(\d+)', constraint)
        if not match:
            raise RuntimeError('Cannot verify installed dependency range: ' + name)
        minimum = tuple(map(int, match.groups()))
        version = tuple(map(int, installed[name].split('.')[:3]))
        same_range = (version[0] == minimum[0] if minimum[0] else
                      version[:2] == minimum[:2] if minimum[1] else version == minimum)
        if version < minimum or not same_range:
            raise RuntimeError('A Linux dependency build is required for ' + name)
    files = {p.relative_to(stage).as_posix(): p for p in stage.rglob('*') if p.is_file()}
    if any('/node_modules/' in '/' + name or '/server/data/' in '/' + name for name in files):
        raise RuntimeError('Staging contains dependencies or persistent data; prepare a clean archive first')
    manifest = {name: hashlib.sha256(path.read_bytes()).hexdigest() for name, path in files.items()}
    stamp = datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ')
    remote_manifest = f'/home/data/panoply-deploy-{stamp}.json'
    request('panoply', 'vfs/' + remote_manifest.removeprefix('/home/'), json.dumps(manifest).encode(),
            method='PUT', headers={'Content-Type': 'application/json'})
    check = f"""import json,hashlib
from pathlib import Path
root=Path('/home/site/wwwroot')
manifest=json.loads(Path({remote_manifest!r}).read_text())
changed=[]
for name,digest in manifest.items():
    path=root/name
    if not path.is_file() or hashlib.sha256(path.read_bytes()).hexdigest()!=digest:
        changed.append(name)
print(json.dumps(changed))
"""
    changed = json.loads(command('panoply', check))
    if changed:
        directory = ROOT / 'server' / 'data'
        directory.mkdir(parents=True, exist_ok=True)
        archive = directory / 'panoply-repair.zip'
        with zipfile.ZipFile(archive, 'w', zipfile.ZIP_DEFLATED) as out:
            for name in changed:
                out.write(files[name], name)
        print(f'Repairing {len(changed)} files ({archive.stat().st_size / 1048576:.2f} MB).', flush=True)
        upload_zip('panoply', archive)
        remaining = json.loads(command('panoply', check))
        if remaining:
            raise RuntimeError('Deployment verification failed: ' + repr(remaining[:10]))
    share_dependencies()
    print(f'All {len(files)} staged files match their remote SHA-256; Linux dependencies verified.')


def migrate_data():
    # Never replace a database after the target has started accepting games.
    if command('panoply', "import os; print(os.path.exists('/home/data/mahjong.db'))") == 'True':
        print('Panoply game database already exists; leaving it intact.')
        return
    source = command('offlinegames', "import os; print(os.path.exists('/home/data/mahjong.db'))")
    if source != 'True':
        print('No legacy game database to migrate.')
        return
    stamp = datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ')
    backup = f'/home/data/mahjong-before-panoply-{stamp}.db'
    az('webapp', 'stop', '-g', RG, '-n', 'offlineGames')
    try:
        # SQLite backup API captures committed state consistently. Keep the source and backup.
        command('offlinegames', f"import sqlite3; s=sqlite3.connect('file:/home/data/mahjong.db?mode=ro',uri=True); d=sqlite3.connect({backup!r}); s.backup(d); d.close(); s.close()")
        # Linux Kudu's VFS root is /home, unlike its command API's absolute paths.
        data = request('offlinegames', 'vfs/' + backup.removeprefix('/home/'))
        local = ROOT / 'server' / 'data' / Path(backup).name
        local.parent.mkdir(parents=True, exist_ok=True)
        local.write_bytes(data)
        with sqlite3.connect(local) as db:
            if db.execute('PRAGMA integrity_check').fetchone()[0] != 'ok':
                raise RuntimeError('Source database failed integrity check')
            counts = {name: db.execute(f'SELECT COUNT(*) FROM "{name}"').fetchone()[0]
                      for name in ('players', 'tables', 'meta')}
        command('panoply', "import os; os.makedirs('/home/data',exist_ok=True)")
        # Exclusive creation prevents an accidental second migration from overwriting live state.
        encoded = base64.b64encode(data).decode()
        command('panoply', f"import base64; p='/home/data/mahjong.db'; f=open(p,'xb'); f.write(base64.b64decode({encoded!r})); f.close()")
        digest = hashlib.sha256(data).hexdigest()
        remote = command('panoply', "import hashlib; print(hashlib.sha256(open('/home/data/mahjong.db','rb').read()).hexdigest())")
        if remote != digest:
            raise RuntimeError('Migrated database hash differs')
        print(f'Migrated game database ({len(data)} bytes, {counts}); SHA-256 verified. Backup: {local}')
    except Exception:
        az('webapp', 'start', '-g', RG, '-n', 'offlineGames')
        raise


def deploy_gateway():
    # Only retire the old runtime once both the destination site and game backend answer correctly.
    with urllib.request.urlopen('https://panoply.azurewebsites.net/offline-games/health', timeout=30) as reply:
        if reply.read().decode().strip() != 'mahjong-online ok':
            raise RuntimeError('Panoply game backend is not healthy')
    directory = ROOT / 'server' / 'data'
    directory.mkdir(parents=True, exist_ok=True)
    archive = directory / 'legacy-gateway.zip'
    package = {'name': 'offlinegames-gateway', 'private': True, 'type': 'module',
               'engines': {'node': '22.x'}, 'scripts': {'start': 'node server/index.js'}}
    with zipfile.ZipFile(archive, 'w', zipfile.ZIP_DEFLATED) as out:
        out.writestr('package.json', json.dumps(package))
        out.write(ROOT / 'server' / 'legacy.js', 'server/index.js')
    # Kudu ZIP extraction avoids a second Oryx dependency build for this dependency-free gateway.
    upload_zip('offlinegames', archive)
    az('webapp', 'config', 'set', '-g', RG, '-n', 'offlineGames', '--startup-file',
       'node /home/site/wwwroot/server/index.js', '--output', 'none')
    az('webapp', 'start', '-g', RG, '-n', 'offlineGames', '--output', 'none')
    az('webapp', 'restart', '-g', RG, '-n', 'offlineGames', '--output', 'none')
    print('Legacy hostname now forwards HTTP/WebSocket traffic to Panoply; it owns no game state.')


if __name__ == '__main__':
    if sys.argv[1:] == ['data']:
        migrate_data()
    elif sys.argv[1:] == ['gateway']:
        deploy_gateway()
    elif sys.argv[1:] == ['repair']:
        repair_deployment()
    else:
        raise SystemExit('Usage: python tools/migrate-azure.py data|gateway|repair')
