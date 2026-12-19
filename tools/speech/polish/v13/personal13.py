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
from twelfth import Editor as Old
from thirteenth import Editor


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
        info=dict(backend=backend,targetLang=args.target_lang)
        results['4B'],info['4B']=sayit(args,'4B',drafts,target_lang=args.target_lang)
        models={'1.2':Old(args.previous),'1.3':Editor(args.model)}
        for model in models.values():
            model.warm()
        info['model']=models['1.3'].config['checkpoint']
        for name,editor in [('1.2',models['1.2']),('base',models['1.3']),('1.3',models['1.3'])]:
            out=results[name]={}
            for k,text in drafts.items():
                row=out[k]=dict(stable=True,times=[])
                review=data['reviews'].get(k) if name!='base' else ({'rows':data['reviews'][k].get('rows',[])} if k in data['reviews'] else None)
                if name=='1.2' and k in data['reviews']:
                    review=data['reviews'][k]
                if name=='1.3' and not review:
                    out[k]=dict(results['base'][k],available=False)
                    continue
                for _ in range(3):
                    t=time.perf_counter()
                    kw=dict(reviews=review) if review else {}
                    candidate,stats=editor.analyze(text,segments=times[k],pcm=raw,**kw)
                    if stats.get('badTiming') or stats.get('fallback'):
                        raise ValueError('Invalid timing or failed generation')
                    row['times'].append(round((time.perf_counter()-t)*1000,2))
                    if candidate!=row.setdefault('text',candidate):
                        row['stable']=False
                    row.update(stats=stats,ms=statistics.median(row['times']))
                if review:
                    row.update(reviewMs=(review.get('ms',0)+review.get('extraMs',0)) if name=='1.3' else review.get('ms',0),available=True,reviewCount=len(review.get('rows',[])))
        return dict(info=info,results=results)
    finally:
        audio.fill(0)
        raw[:]=bytes(len(raw))


if __name__=='__main__':
    p=argparse.ArgumentParser()
    for key in ['model','previous','bin','sayit']:
        p.add_argument(key,type=Path)
    p.add_argument('--target-lang',choices=['中文','英文'],default='中文')
    p.set_defaults(repeat=3)
    print(json.dumps(run(p.parse_args())))
