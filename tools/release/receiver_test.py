"""在临时树演练接收端，绝不触及实际下载目录。"""
import hashlib
import importlib.util
import io
import sys
import tempfile
from pathlib import Path
from zipfile import ZipFile

spec = importlib.util.spec_from_file_location('receiver', sys.argv[1])
r = importlib.util.module_from_spec(spec)
spec.loader.exec_module(r)
with tempfile.TemporaryDirectory() as tmp:
    r.ROOT = Path(tmp)
    r.STORE = r.ROOT / '.morai-publish'
    r.LIVE = r.ROOT / 'app/relay-server/static'
    r.LIVE.mkdir(parents=True)
    old = '0.1.14-20261213'
    new = '0.1.15-20261214'
    (r.LIVE / 'download.html').write_text('/downloads/windows/' + old + '/')
    streams = {}
    page = ''
    for platform, names in r.packages('0.1.15').items():
        (r.ROOT / 'downloads' / platform).mkdir(parents=True)
        for name in names:
            streams[name] = name.encode()
        for name in names + ['SHA256SUMS.txt']:
            page += 'href="/downloads/{}/{}/{}"'.format(platform, new, name)
    data = io.BytesIO()
    with ZipFile(data, 'w') as z:
        for filename in ('index.html', 'download.html', 'app.js', 'sw.js', 'vendor/l2d.js'):
            z.writestr('static/' + filename, page)
    streams['MORAI-Relay-Static-0.1.15.zip'] = data.getvalue()
    hashes = []
    for name, content in streams.items():
        sys.stdin = io.TextIOWrapper(io.BytesIO(content))
        digest = hashlib.sha256(content).hexdigest()
        hashes.append(digest)
        r.main('put {} {} {}'.format(new, name, digest))
    for command in ('put ' + new + ' ../secret ' + hashes[0], 'prepare ' + new + ' ' + ' '.join(reversed(hashes)), 'whoami'):
        try:
            r.main(command)
            raise AssertionError(command)
        except ValueError:
            pass
    r.main('prepare ' + new + ' ' + ' '.join(hashes))
    assert r.current() == old
    r.main('activate ' + new)
    assert r.current() == new
    r.main('rollback ' + new)
    assert r.current() == old
    r.main('activate ' + new)
    assert r.current() == new
    evil = r.ROOT / 'bad.zip'
    with ZipFile(str(evil), 'w') as z:
        z.writestr('static/../bad', 'bad')
    try:
        r.unpack(evil, r.ROOT)
        raise AssertionError('路径穿越未拦截')
    except ValueError:
        pass
    print('MORAI isolated publish/rollback OK')
