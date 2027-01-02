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
from fourteenth import Editor as Old
from fifteenth import Editor
from phonetic13 import Index
from select14 import plan


def run(args):
    data=json.load(sys.stdin)
    raw=bytearray(base64.b64decode(data['audio'],validate=True))
    data.pop('audio')
    audio=np.frombuffer(raw,dtype='<i2').astype(np.float32)/32768.
    try:
        groups=data['ranges']
        ranges={f'{k}{i}':[seg] for k,v in groups.items() for i,seg in enumerate(v)}
        parts=data['drafts']
        if args.prepare:
            backend,outputs=transcribe(audio,ranges,args)
            for key,segs in groups.items():
                parts[key]=[outputs[f'{key}{i}'] for i in range(len(segs))]
        else:
            backend=data['backend']
        drafts={}
        times={}
        for key,items in parts.items():
            drafts[key]=' '.join(items)
            times[key]=[dict(text=s,start=l/16,end=r/16) for s,(l,r) in
                        zip(items,groups['full' if key=='full' else 'fixed'],strict=True)]
        if args.prepare:
            index=Index(args.model/'readings.gz')
            return dict(backend=backend,drafts=parts,times=times,plans={k:plan(index,v) for k,v in times.items()})
        results=dict(asr={k:dict(text=s) for k,s in drafts.items()})
        info=dict(backend=backend,targetLang=args.target_lang)
        results['4B'],info['4B']=sayit(args,'4B',drafts,target_lang=args.target_lang)
        models={'1.4':Old(args.previous),'1.5':Editor(args.model)}
        for model in models.values():
            model.warm()
        info['model']=models['1.5'].config['checkpoint']
        for name,editor in [('1.4',models['1.4']),('base',models['1.5']),('1.5',models['1.5'])]:
            out=results[name]={}
            for k,text in drafts.items():
                row=out[k]=dict(stable=True,times=[])
                full=data['reviews'][k]
                review=full if name=='1.5' else dict(rows=full.get('rows',[]),ms=full.get('ms',0))
                row.update(attempted=full['attempted'] if name=='1.5' else 0,
                           reviewedMs=full['consumedMs'] if name=='1.5' else 0,
                           timedOut=full['timedOut'] if name=='1.5' else False,
                           selected=len(full['acoustic']) if name=='1.5' else 0,
                           extraMs=full['extraMs'] if name=='1.5' else 0)
                for _ in range(3):
                    t=time.perf_counter()
                    kw=dict(reviews=review) if review else {}
                    candidate,stats=editor.analyze(text,segments=times[k],pcm=raw,**kw)
                    if stats.get('badTiming') or stats.get('fallback') or stats.get('proposalFallback'):
                        raise ValueError('Invalid timing or failed generation')
                    row['times'].append(round((time.perf_counter()-t)*1000,2))
                    if candidate!=row.setdefault('text',candidate):
                        row['stable']=False
                    row.update(stats=stats,ms=statistics.median(row['times']))
                if review:
                    row.update(reviewMs=(review.get('ms',0)+review.get('extraMs',0)) if name=='1.5' else review.get('ms',0),available=True,reviewCount=len(review.get('rows',[])))
        return dict(info=info,results=results)
    finally:
        audio.fill(0)
        raw[:]=bytes(len(raw))


if __name__=='__main__':
    p=argparse.ArgumentParser()
    for key in ['model','previous','bin','sayit']:
        p.add_argument(key,type=Path)
    p.add_argument('--target-lang',choices=['中文','英文'],default='中文')
    p.add_argument('--prepare',action='store_true')
    p.set_defaults(repeat=3)
    print(json.dumps(run(p.parse_args())))

