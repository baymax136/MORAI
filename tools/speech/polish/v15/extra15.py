"""Prepare a text-only baseline for old diagnostics and synthetic voice inputs."""
import sys,json
from pathlib import Path
from argparse import Namespace
from controls14 import read,fingerprint
from compare import sayit
from hashlib import sha256

def get(w,name):
    here=Path(__file__).parent
    if name=='prior':return read(here.parent/'v14/challenge14.json')
    records=read(here/'challenge15.json')[:80]
    folder=w/'spoken15'
    waves=read(folder/'asr.json')
    for k,(r,wave) in enumerate(zip(records,waves,strict=True)):
        assert wave['key']==sha256(r['expected'].encode()).hexdigest()
        assert wave['sha256']==sha256((folder/f'{k}.pcm').read_bytes()).hexdigest()
        r['input']=wave['segments'][0]['text']
    return records

def baseline(w,say):
    args=Namespace(bin=w/'sayit',sayit=say,repeat=1,score_empty=True)
    data={k:[r['input'] for r in get(w,k)] for k in ['prior','spoken']}
    inputs={k+str(i):s for k,rows in data.items() for i,s in enumerate(rows) if s.strip()}
    out,worker=sayit(args,'4B',inputs,target_lang='中文')
    assert worker['gpu'] and set(out)==set(inputs)
    (w/'extra-ctrl.json').write_text(json.dumps(dict(drafts=data,control=out,worker=worker,fingerprint=fingerprint(data)),ensure_ascii=False),'utf8')
    print(worker,len(out),flush=True)
if __name__=='__main__':baseline(*map(Path,sys.argv[1:]))
