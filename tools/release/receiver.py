"""仅由 OpenSSH 强制命令调用。各版本暂存区和回滚副本不对外提供。"""
import ctypes
import hashlib
import os
from pathlib import Path
import re
import shutil
import stat
import sys
import tempfile
import zipfile

ROOT = Path('/www/wwwroot/morai-relay')
LIVE = ROOT / 'app/relay-server/static'
STORE = ROOT / '.morai-publish'
VERSION = r'(?:0|[1-9]\d{0,5})(?:\.(?:0|[1-9]\d{0,5})){2}'


def require(ok):
    if not ok:
        raise ValueError('拒绝无效发布操作')


def digest(path):
    h = hashlib.sha256()
    with path.open('rb') as src:
        for chunk in iter(lambda: src.read(1024 * 1024), b''):
            h.update(chunk)
    return h.hexdigest()


def packages(version):
    return {
        'windows': ['MORAI-Windows-x64-Setup.exe', 'MORAI-Windows-x64-Portable.exe'],
        'macos': ['MORAI-Mac-' + arch + ext for arch in ('arm64', 'x64') for ext in ('.dmg', '.zip')],
        'android': ['MORAI-Android-' + version + '-Debug.apk']
    }


def receive(target, expected):
    require(re.fullmatch('[0-9a-f]{64}', expected))
    if target.exists():
        require(digest(target) == expected)
        return
    temp = target.with_suffix('.partial')
    try:
        size = 0
        with temp.open('wb') as dst:
            for data in iter(lambda: sys.stdin.buffer.read(1024 * 1024), b''):
                size += len(data)
                require(size < 1024 ** 3)
                dst.write(data)
        require(size and digest(temp) == expected)
        temp.rename(target)
    finally:
        if temp.exists():
            temp.unlink()


def unpack(archive, directory):
    with zipfile.ZipFile(str(archive)) as z:
        require(len(z.infolist()) < 3000 and sum(f.file_size for f in z.infolist()) < 256 * 1024 ** 2)
        for item in z.infolist():
            name = item.filename.rstrip('/')
            require(re.fullmatch(r'static(?:/[a-zA-Z0-9_@+-][a-zA-Z0-9_.@+-]*)*', name))
            require(not stat.S_ISLNK(item.external_attr >> 16))
            if item.is_dir():
                continue
            path = directory / name
            require(path.suffix in ('.js', '.mjs', '.html', '.css', '.svg', '.png', '.woff2', '.json', '.webmanifest', '.ico', '.webp', '.jpg', '.wasm'))
            path.parent.mkdir(mode=0o755, parents=True, exist_ok=True)
            with z.open(item) as src, path.open('xb') as dest:
                shutil.copyfileobj(src, dest)
    for name in ('index.html', 'download.html', 'app.js', 'sw.js', 'vendor/l2d.js'):
        require((directory / 'static' / name).is_file())


def current():
    page = LIVE / 'download.html'
    require(not LIVE.is_symlink() and not page.is_symlink())
    html = page.read_text(encoding='utf8')
    if '<meta name="morai-batch"' in html:
        return page_versions(html)['batch']
    return re.search(r'/downloads/windows/(' + VERSION + r'-\d{8})/', page.read_text(encoding='utf8')).group(1)


def exchange(other):
    require(other.is_dir() and not other.is_symlink() and not LIVE.is_symlink())
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.renameat2(-100, os.fsencode(other), -100, os.fsencode(LIVE), 2):
        raise OSError(ctypes.get_errno(), '静态目录交换失败')



def page_versions(html):
    pattern = VERSION + r'-\d{8}'
    ids = {}
    for platform in ('windows', 'macos', 'android'):
        matches = set(re.findall('/downloads/' + platform + '/(' + pattern + ')/', html))
        require(len(matches) == 1)
        ids[platform] = matches.pop()
    for key in ('batch', 'web'):
        matches = re.findall('<meta name="morai-' + key + '" content="(' + pattern + ')">', html)
        require(len(matches) <= 1)
        ids[key] = matches[0] if matches else ids['windows']
    return ids


def newer_id(left, right):
    return tuple(map(int, left.split('-')[0].split('.'))) > tuple(map(int, right.split('-')[0].split('.')))


def prepare_selected(folder, release, args):
    require(len(args) >= 6)
    previous, web_id, windows, macos, android = args[:5]
    for value in args[:5]:
        require(re.fullmatch(VERSION + r'-\d{8}', value))
    old = page_versions((LIVE / 'download.html').read_text(encoding='utf8'))
    require(old['batch'] == previous)
    ids = dict(web=web_id, windows=windows, macos=macos, android=android)
    changed = [p for p in ids if ids[p] != old[p]]
    require(changed and all(newer_id(ids[p], old[p]) for p in changed))
    groups = packages(android.split('-')[0])
    selected = {p: names for p, names in groups.items() if p in changed}
    archive = ('MORAI-Relay-Static-' if 'web' in changed else 'MORAI-Download-') + release.split('-')[0] + '.zip'
    prepare(folder, release, selected, archive, args[5:], ids)


def prepare(folder, release, groups, web, expected, ids=None):
    paths = [n for names in groups.values() for n in names] + [web]
    require(len(expected) == len(paths))
    for name, check in zip(paths, expected):
        require(digest(folder / name) == check)
    with tempfile.TemporaryDirectory(dir=str(folder)) as temp:
        stage = Path(temp)
        if web.startswith('MORAI-Download-'):
            # Only the download page may change in a client-only batch.
            with zipfile.ZipFile(str(folder / web)) as archive:
                require(archive.namelist() == ['static/download.html'])
                require(archive.infolist()[0].file_size < 4 * 1024 ** 2)
                require(not any(p.is_symlink() for p in LIVE.rglob('*')))
                shutil.copytree(str(LIVE), str(stage / 'static'))
                (stage / 'static/download.html').write_bytes(archive.read('static/download.html'))
        else:
            unpack(folder / web, stage)
        html = (stage / 'static/download.html').read_text(encoding='utf8')
        if ids:
            require(page_versions(html) == dict(ids, batch=release))
            for platform, names in packages(ids['android'].split('-')[0]).items():
                for name in names + ['SHA256SUMS.txt']:
                    path = '/downloads/{}/{}/{}'.format(platform, ids[platform], name)
                    require('href="' + path + '"' in html)
                    require('href="https://oss.xwksj.com/morai' + path + '"' in html)
                    if platform not in groups:
                        require((ROOT / path[1:]).is_file())
        for platform, names in groups.items():
            directory = ids[platform] if ids else release
            dest = ROOT / 'downloads' / platform / directory
            require(not dest.parent.is_symlink() and not dest.is_symlink())
            pkg = stage / platform
            pkg.mkdir(mode=0o755)
            sums = ''
            for name in names:
                os.link(str(folder / name), str(pkg / name))
                sums += expected[paths.index(name)] + '  ' + name + '\n'
            (pkg / 'SHA256SUMS.txt').write_text(sums, encoding='ascii')
            for item in pkg.iterdir():
                require('href="/downloads/{}/{}/{}"'.format(platform, directory, item.name) in html)
                if dest.exists():
                    require(digest(dest / item.name) == digest(item))
            if not dest.exists():
                pkg.rename(dest)
        if (folder / 'static').exists():
            require(digest(folder / 'static/download.html') == digest(stage / 'static/download.html'))
        else:
            (stage / 'static').rename(folder / 'static')
        (folder / 'previous').write_text(current(), encoding='ascii')


def main(command):
    import fcntl
    os.umask(0o022)
    require(ROOT.resolve() == ROOT and LIVE.parent.resolve() == LIVE.parent)
    STORE.mkdir(mode=0o700, exist_ok=True)
    require(not STORE.is_symlink() and STORE.stat().st_uid == os.geteuid())
    lock = (STORE / 'lock').open('a')
    fcntl.flock(lock, fcntl.LOCK_EX)
    if command == 'status':
        print('MORAI/2', current())
        return
    op, release, *args = command.split()
    require(re.fullmatch(VERSION + r'-\d{8}', release))
    version = release.split('-')[0]
    groups = packages(version)
    web = 'MORAI-Relay-Static-' + version + '.zip'
    names = [n for group in groups.values() for n in group] + [web]
    folder = STORE / release
    if op == 'rollback':
        require(not args and current() == release and (folder / 'previous').is_file())
        require((folder / 'previous').read_text() in (folder / 'static/download.html').read_text(encoding='utf8'))
        exchange(folder / 'static')
    elif op == 'activate':
        require(not args and (folder / 'previous').read_text() == current())
        require(release in (folder / 'static/download.html').read_text(encoding='utf8'))
        exchange(folder / 'static')
    else:
        require(tuple(map(int, version.split('.'))) > tuple(map(int, current().split('-')[0].split('.'))))
        if op in ('has', 'put'):
            require(len(args) == 2)
            require(args[0] in names or args[0] == 'MORAI-Download-' + version + '.zip' or
                    re.fullmatch(r'MORAI-Android-' + VERSION + r'-Debug\.apk', args[0]))
            target = folder / args[0]
            if op == 'has':
                print('OK' if target.exists() and digest(target) == args[1] else 'MISSING')
                return
            folder.mkdir(mode=0o700, exist_ok=True)
            receive(target, args[1])
        elif op == 'prepare2':
            prepare_selected(folder, release, args)
        elif op == 'prepare':
            require('<meta name="morai-batch"' not in (LIVE / 'download.html').read_text(encoding='utf8'))
            prepare(folder, release, groups, web, args)
        else:
            raise ValueError('操作不支持')
    print('OK')


if __name__ == '__main__':
    try:
        main(os.environ.get('SSH_ORIGINAL_COMMAND', ''))
    except Exception as error:
        print('发布失败', type(error).__name__, str(error)[:120], file=sys.stderr)
        sys.exit(1)
