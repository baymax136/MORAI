"""Untouched microphone excerpts for a final independent replication.

AISHELL-4, OpenSLR 111, CC BY-SA 4.0. The pinned FLAC mirror does
not include every TextGrid. Read only the verified prefix of the
original archive, match the exact entry, and never unpack paths.
"""
import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
import hashlib
import io
from pathlib import Path
import re
import tarfile
import zlib
from field19 import digest, load
from download import download, verify

HERE = Path(__file__).resolve().parent
META = HERE/'rooms19.json'


def catalog():
    data = load(META)
    assert data['url']=='https://www.openslr.org/resources/111/train_M.tar.gz'
    assert data['bytes']==6291456
    assert len(data['files'])==47
    assert re.fullmatch(r'[0-9a-f]{40}', data['rev'])
    for key, entry in data['files'].items():
        assert re.fullmatch(r'202007(?:04|05|10|12|13|14)_M_R[0-9]{3}S[0-9]{2}C[0-9]{2}', key)
        assert entry['source']=='train_M/TextGrid/'+key+'.TextGrid'
        assert entry['path']=='train_M/wav/'+key+'.flac'
    return data


def prefix(record):
    import requests
    size = record['bytes']
    for host in ('www.openslr.org', 'openslr.elda.org'):
        try:
            with requests.get(record['url'].replace('www.openslr.org',host),
                              headers={'Range':f'bytes=0-{size-1}'},stream=True,timeout=(12,120)) as response:
                response.raise_for_status()
                data = next(response.iter_content(size))
            if len(data)==size and hashlib.sha256(data).hexdigest()==record['archivePrefix']:
                return data
        except requests.RequestException:
            pass
    raise OSError('Could not verify the AISHELL-4 train_M archive prefix')


def labels(root, record):
    required = {v['source']:k for k,v in record['files'].items()}
    plain = zlib.decompressobj(16+zlib.MAX_WBITS).decompress(prefix(record),70000000)
    with tarfile.open(fileobj=io.BytesIO(plain), mode='r:') as data:
        for item in data:
            if item.size>5000000:
                break
            if not item.isfile() or item.name not in required:
                continue
            key = required.pop(item.name)
            path = root/(key+'.TextGrid')
            contents = data.extractfile(item).read()
            assert hashlib.sha256(contents).hexdigest()==record['files'][key]['sha']
            if path.exists():
                assert path.read_bytes()==contents
            else:
                path.write_bytes(contents)
    assert not required


def check(root, record):
    for key,entry in record['files'].items():
        assert digest(root/(key+'.TextGrid'))==entry['sha']
        assert verify(root/(key+'.flac'),entry)
    print(len(record['files']),Counter(k[:8] for k in record['files']),flush=True)


def fetch(w):
    record = catalog()
    root = w/'a5source'
    root.mkdir(parents=True,exist_ok=True)
    if not all((root/(k+'.TextGrid')).is_file() for k in record['files']):
        labels(root,record)
    link = 'https://huggingface.co/datasets/AISHELL/AISHELL-4/resolve/'+record['rev']+'/'
    with ThreadPoolExecutor(7) as pool, ThreadPoolExecutor(2) as dispatch:
        def obtain(key):
            download(root/(key+'.flac'),record['files'][key],link,pool)
        list(dispatch.map(obtain,record['files']))
    check(root,record)


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('Assertions required')
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('work',type=Path)
    p.add_argument('--offline',action='store_true')
    args = p.parse_args()
    if args.offline:
        check(args.work/'a5source',catalog())
    else:
        fetch(args.work)
