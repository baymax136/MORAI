"""Regenerate ASR on the selected public panels. Deliberately no label access in the recognizer."""
import hashlib
import json
from pathlib import Path
import sys
import time
from types import SimpleNamespace

SRC = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SRC))
from speech import Recognizer, Turn


def rows(work, name):
    manifest = work / ('audio'+name) / 'manifest.json'
    return json.loads(manifest.read_text('utf8'))


def raw(work, row):
    p = (work / row['audio']).resolve(strict=True)
    if not p.is_relative_to(work) or p.suffix != '.pcm':
        raise ValueError('bad audio path')
    b = p.read_bytes()
    if hashlib.sha256(b).hexdigest() != row['sha256']:
        raise ValueError('audio changed')
    return b


def resume(path):
    if path.exists():
        return [json.loads(line) for line in path.read_text('utf8').splitlines()]
    return []


def digest(x):
    return hashlib.sha256(x.encode('utf-8')).hexdigest()


def run(work, root, panels):
    with Recognizer(root / 'sayit/runtime-2.2.1', root / 'sayit') as rec:
        print('backend', rec.backend, flush=True)
        assert 'Vulkan' in rec.backend or 'CUDA' in rec.backend
        for name in panels:
            deadline = time.monotonic()+2700
            while not (work / ('audio'+name) / 'manifest.json').exists():
                if time.monotonic()>deadline:
                    raise TimeoutError('Missing panel '+name)
                time.sleep(3)
            data = rows(work, name)
            out = work / ('spoken-'+name+'.jsonl')
            records = resume(out)
            assert len(records) <= len(data) and all(x['sha256']==y['sha256'] for x,y in zip(records,data))
            start = time.monotonic()
            with out.open('a',encoding='utf8') as file:
                for i,row in enumerate(data[len(records):],len(records)+1):
                    turn = Turn(SimpleNamespace(rec=rec,vad=None),lambda *a,**k:None)
                    try:
                        turn.push(raw(work,row),preview=False)
                        text = turn.finish()
                    except ValueError as e:
                        if not str(e).startswith('没有识别到有效'):raise
                        text = ''
                    finally:
                        turn.clear()
                    print(json.dumps(dict(sha256=row['sha256'],text=text,segments=len(turn.splits)),
                                     ensure_ascii=False),file=file,flush=True)
                    if i%100==0 or i==len(data):
                        print(name,i,len(data),round(time.monotonic()-start,2),flush=True)


if __name__=='__main__':
    run(Path(sys.argv[1]).resolve(),Path(sys.argv[2]).resolve(),sys.argv[3:])
