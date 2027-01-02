"""Personal benchmark helper. Receives no reference and writes no files."""
import argparse
import base64
import json
from pathlib import Path
import statistics
import sys
import time
import numpy as np
from compare import transcribe, sayit, benchmark
from engine import Editor


def run(args):
    data=json.load(sys.stdin)
    raw=bytearray(base64.b64decode(data['audio'],validate=True))
    data.pop('audio')
    audio=np.frombuffer(raw,dtype='<i2').astype(np.float32)/32768.
    try:
        groups=data['ranges']
        ranges={f'{k}{i}':[seg] for k,v in groups.items() for i,seg in enumerate(v)}
        backend,outputs=transcribe(audio,ranges,args)
        parts=data['drafts']
        for key,segs in groups.items():
            parts[key]=[outputs[f'{key}{i}'] for i in range(len(segs))]
        drafts={}
        times={}
        for key,items in parts.items():
            drafts[key]=' '.join(items)
            times[key]=[dict(text=s,start=l/16,end=r/16) for s,(l,r) in
                        zip(items,groups['full' if key=='full' else 'fixed'],strict=True)]
        results=dict(asr={k:dict(text=s) for k,s in drafts.items()})
        info=dict(backend=backend)
        results['4B'],info['4B']=sayit(args,'4B',drafts)
        editor=Editor(args.model)
        editor.warm()
        results['0.6']=benchmark(editor.fast.polish,drafts,3)
        results['plain']=benchmark(editor.polish,drafts,3)
        out=results['0.7']={}
        for k,text in drafts.items():
            row=out[k]=dict(stable=True,times=[])
            for _ in range(3):
                t=time.perf_counter()
                candidate,stats=editor.analyze(text,segments=times[k],pcm=raw)
                if stats.get('badTiming') or stats.get('fallback'):
                    raise ValueError('Invalid timing or failed generation')
                row['times'].append(round((time.perf_counter()-t)*1000,2))
                if candidate!=row.setdefault('text',candidate):
                    row['stable']=False
                row.update(stats=stats,ms=statistics.median(row['times']))
        return dict(info=info,results=results)
    finally:
        audio.fill(0)
        raw[:]=bytes(len(raw))


if __name__=='__main__':
    p=argparse.ArgumentParser()
    for key in ['model','bin','sayit']:
        p.add_argument(key,type=Path)
    p.set_defaults(repeat=3)
    print(json.dumps(run(p.parse_args())))
