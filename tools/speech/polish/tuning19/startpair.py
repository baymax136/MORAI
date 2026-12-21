"""Alternate sequential and concurrent startup in fresh Windows processes.

Include the first real WAV in each process to catch delayed initialization,
device fallback and changes to the draft, final text or review points.
"""
from pathlib import Path
from statistics import median
from unittest.mock import patch
import argparse
import hashlib
import json
import os
import sys
import wave

HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
from preparecheck import trial


def test(home,models,wav,out):
    if not __debug__ or (os.cpu_count() or 1)<6 or out.exists():
        raise ValueError('Requires assertions, six logical CPUs and a new output file.')
    with wave.open(str(wav),'rb')as f:
        assert (f.getsampwidth(),f.getframerate(),f.getnchannels())==(2,16000,1)
        data=f.readframes(f.getnframes())
    rows=[]
    for i in range(4):
        for active in (i%2,1-i%2):
            with patch.dict(os.environ,MORAI_POLISH_PARALLEL_START=str(active)):
                record=trial(home,models,data,'off')
            row=dict(record,concurrent=active,index=i)
            rows.append(row)
            print(row,flush=True)
    assert len({p['check']for p in rows})==1
    readings={k:{label:median(r[label]for r in rows if r['concurrent']==v)
                 for label in ('openMs','draftMs','doneMs')}
              for v,k in enumerate(('serial','parallel'))}
    digest=lambda b:hashlib.sha256(b).hexdigest()
    report=dict(median=readings,tests=rows,pcm=digest(data),
                code={s:digest((home/s).read_bytes())for s in ('local.py','polish19.py')},
                script=digest(Path(__file__).read_bytes()))
    with out.open('x',encoding='utf8')as f:
        json.dump(report,f,ensure_ascii=False,sort_keys=True)
    print(readings)


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    for name in ('home','models','wav','out'):
        p.add_argument(name,type=Path)
    a=p.parse_args()
    test(a.home.resolve(),a.models.resolve(),a.wav,a.out)

