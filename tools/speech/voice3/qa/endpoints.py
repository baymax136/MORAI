"""Simulate stop thresholds over complete audio. No microphone or ASR inference.

Use the same streaming detector and 100 ms capture cadence as the desktop.
A later detector response is a risk indicator, not a verified missed word.
"""
from collections import Counter
from hashlib import sha256
from pathlib import Path
import json
import sys

HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
from recognize import rows, raw
from speech import VoiceDetector, BPS
from score import PANELS

DELAYS=(1200,2300,3500)
HOP=BPS//10
PAD=bytes(4*BPS)


def probe(vad,pcm):
    vad.reset()
    source=memoryview(pcm+PAD)
    observed={}
    for pos in range(HOP,len(source)+1,HOP):
        vad.feed(source[:pos])
        for delay in DELAYS:
            if delay not in observed and vad.idle>=delay/1000:
                observed[delay]=(pos//32,vad.frames,vad.last//32)
    return dict(last=vad.last//32,frames=vad.frames,settings={
        str(k):dict(stop=s,late=vad.frames-n,lastBefore=last)
        for k,(s,n,last) in observed.items()})


def evaluate(work,root):
    vad=VoiceDetector(root)
    data={}
    for source in ('inputs','holdout','independent'):
        for row in json.loads((work/(source+'.json')).read_text('utf-8-sig')):
            pcm=(work/(row['id']+'.pcm')).read_bytes()
            assert sha256(pcm).hexdigest()==row['sha256']
            data[row['id']]=probe(vad,pcm)
    print('R01',data['R01'],flush=True)
    out=work/'endpoints.json'
    result={'cases':data,'groups':{}}
    for panel,keys in PANELS.items():
        key='fresh' if panel=='fresh' else 'previous'
        group=result['groups'].setdefault(key,{str(k):Counter() for k in DELAYS})
        for name in keys.split():
            for clip in rows(work,name):
                v=probe(vad,raw(work,clip))
                for threshold,counts in group.items():
                    r=v['settings'].get(threshold)
                    counts.update(n=1,missing=int(not r),late=int(bool(r and r['late']>0)),
                                  risk=int(bool(r and r['late']>=4)))
            print(name,group,flush=True)
    out.write_text(json.dumps(result,ensure_ascii=False,indent=2),'utf8')


if __name__=='__main__':
    evaluate(*(Path(p).resolve(strict=True) for p in sys.argv[1:3]))
