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

    def partial(batch, ids, update_web, extra=None):
        old_ids = r.page_versions((r.LIVE / 'download.html').read_text())
        html = '<meta name="morai-batch" content="{}"><meta name="morai-web" content="{}">'.format(batch, ids['web'])
        uploads = []
        for platform, names in r.packages(ids['android'].split('-')[0]).items():
            for name in names + ['SHA256SUMS.txt']:
                link = '/downloads/{}/{}/{}'.format(platform, ids[platform], name)
                html += 'href="{}" href="https://oss.xwksj.com/morai{}"'.format(link, link)
            if old_ids[platform] != ids[platform]:
                uploads.extend((name, (name + batch).encode()) for name in names)
        data = io.BytesIO()
        with ZipFile(data, 'w') as z:
            z.writestr('static/download.html', html)
            if update_web:
                for filename in ('index.html', 'app.js', 'sw.js', 'vendor/l2d.js'):
                    z.writestr('static/' + filename, batch)
            if extra:
                z.writestr(extra, 'unwanted')
        uploads.append((('MORAI-Relay-Static-' if update_web else 'MORAI-Download-') + batch.split('-')[0] + '.zip', data.getvalue()))
        checks = []
        for name, content in uploads:
            sys.stdin = io.TextIOWrapper(io.BytesIO(content))
            check = hashlib.sha256(content).hexdigest()
            checks.append(check)
            r.main('put {} {} {}'.format(batch, name, check))
        args = [batch, old_ids['batch']] + [ids[p] for p in ('web', 'windows', 'macos', 'android')] + checks
        r.main('prepare2 ' + ' '.join(args))
        r.main('prepare2 ' + ' '.join(args))
        assert r.current() == old_ids['batch']
        r.main('activate ' + batch)
        assert r.page_versions((r.LIVE / 'download.html').read_text()) == dict(ids, batch=batch)

    ids = dict(windows=new, macos=new, android=new, web='0.1.16-20261215')
    partial('0.1.16-20261215', ids, True)
    ids['android'] = '0.2.0-20261216'
    partial('0.1.17-20261216', ids, False)
    assert (r.LIVE / 'app.js').read_text() == '0.1.16-20261215'
    r.main('rollback 0.1.17-20261216')
    assert r.current() == '0.1.16-20261215'
    r.main('activate 0.1.17-20261216')
    ids['windows'] = '0.1.16-20261217'
    ids['macos'] = '0.1.18-20261217'
    partial('0.1.18-20261217', ids, False)
    assert (r.LIVE / 'app.js').read_text() == '0.1.16-20261215'
    ids['web'] = '0.1.17-20261218'
    ids['android'] = '0.2.1-20261218'
    partial('0.1.19-20261218', ids, True)
    for num, version, extra in [(20, '0.1.15', None), (21, '0.2.2', 'static/app.js')]:
        try:
            partial('0.1.{}-20261219'.format(num), dict(ids, android=version+'-20261219'), False, extra)
            raise AssertionError('应阻止降级或夹带网页文件')
        except ValueError:
            pass
    assert r.current() == '0.1.19-20261218'
    evil = r.ROOT / 'bad.zip'
    with ZipFile(str(evil), 'w') as z:
        z.writestr('static/../bad', 'bad')
    try:
        r.unpack(evil, r.ROOT)
        raise AssertionError('路径穿越未拦截')
    except ValueError:
        pass
    print('MORAI isolated publish/rollback OK')
