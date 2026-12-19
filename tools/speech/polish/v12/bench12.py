"""Paired offline comparisons. No microphone recording passes through this evaluator."""
from pathlib import Path
from collections import Counter
from hashlib import sha256
from statistics import median
import argparse
import json
import time
from bench5 import metrics
from contrast import key
from judge import letters
from eleventh import Editor as Previous,digest
from compare import sayit

ALL=('text','voice','manual','natural','pairs')
SIZES=dict(zip(ALL,(64,64,64,64,48)))


def read(path):
    return json.loads(path.read_text('utf8'))


def rows(work,name):
    if name in ('natural','manual'):
        folder=work/'session12'
        records=read(folder/'manifest.json')
        if name=='manual':
            return [dict(input=p['original'],expected=p['expected'],group=p['group']) for p in records]
        base=[]
        for i,(p,row) in enumerate(zip(records,read(folder/'asr.json'),strict=True)):
            path=folder/(p['code']+'.pcm')
            if i!=row['i'] or row['code']!=p['code'] or p['sha256']!=row['sha256'] or digest(path)!=p['sha256']:
                raise ValueError('Mismatched test data')
            base.append(dict(input=row['segments'][0]['text'],expected=p['expected'],group=p['group'],
                             path=path,segments=row['segments'],audio=p['sha256']))
        return base
    if name in ('text','voice'):
        lines=read(Path(__file__).with_name('fresh12.json'))
        base=[dict(input=p[0],expected=p[-1],group=g,speak=p[-1] if g in ('同音与近音','语义补全') else p[0]) for g,pairs in lines.items() for p in pairs]
        if name=='text':
            return base
    path=work/name
    data=read(path/'asr.json')
    if name=='pairs':
        base=read(Path(__file__).with_name('pairs12.json'))
        for p,s in zip(base,data,strict=True):
            if sha256((p.pop('left')+'\0'+p.pop('right')).encode()).hexdigest()!=s['key']:
                raise ValueError('Unexpected lead')
            p['reviews']=s['reviews']
    for i,(obj,s) in enumerate(zip(base,data,strict=True)):
        pcm=path/f'{i}.pcm'
        if s['i']!=i or digest(pcm)!=s['sha256'] or pcm.stat().st_size!=s['bytes']:
            raise ValueError('Unexpected waveform')
        if name=='voice' and s['key']!=sha256(obj['speak'].encode()).hexdigest():
            raise ValueError('Wrong test sentence')
        obj.update(input=' '.join(v['text'] for v in s['segments']).strip(),
                   path=pcm,segments=s['segments'],audio=s['sha256'])
        if 'speakerId' in s:
            obj['speaker']=s['speakerId']
    return base


def evaluate(args):
    work=args.work
    name=args.suite
    examples=rows(work,name)
    if len(examples)!=SIZES[name] :
        raise ValueError('Missing evaluation rows')
    # Submit only fixed input drafts, with no per-case demonstrations.
    inputs={str(i):r['input'] for i,r in enumerate(examples) if r['input'].strip()}
    fingerprint=sha256(json.dumps(inputs,ensure_ascii=False).encode()).hexdigest()
    args.repeat=1
    args.score_empty=True
    cache=work/(name+'-4b.json')
    if args.collect:
        result,worker=sayit(args,'4B',inputs)
        cache.write_text(json.dumps(dict(data=result,worker=worker,sha=fingerprint)),'utf8')
        print(name,'control',len(inputs),worker,flush=True)
        return
    controls=read(cache)
    if set(controls['data'])!=set(inputs):
        raise RuntimeError('Incomplete control set')
    if controls['sha']!=fingerprint:
        raise ValueError('Input mismatch')
    from twelfth import Editor
    old=Previous(args.previous/'model')
    old.warm()
    editor=Editor(args.model)
    editor.warm()
    editor.polish('如果天气，如果天气很差就待在家里。')
    custom=name in ('text','voice','pairs')
    norm=key if custom else letters
    stats=Counter()
    times={k:[] for k in ['1.1','base','1.2','4B']}
    data=[]
    recorded=[]
    overlap=Counter()
    sources={stage+'-'+s:set(keys) for stage in ('language','audio','context','focus','lexical')
             for s,keys in read(work/(stage+'-hashes.json')).items()}
    prev=args.previous
    hist=[r for f in ('text','voice','pairs') for r in read(prev/(f+'.json'))['rows']]
    sources['oldExamples']={sha256(letters(x).encode()).hexdigest() for r in hist for x in (r['input'],r['expected'])}
    if name in ('natural','manual'):
        from fieldtalk import HELD
        trained=read(args.out/'training.json')['audio']['natural']['speakers']
        checked={r['speaker'] for r in read(work/'session12/manifest.json')}
        assert HELD<=checked and not set(trained)&checked
    for i,r in enumerate(examples):
        x=r['input']
        pcm=r['path'].read_bytes() if 'path' in r else None
        case={sha256(letters(t).encode()).hexdigest() for t in [x,r['expected']]}
        for k,s in sources.items():
            overlap[k]+=int(bool(case&s))
        output={'asr':x}
        timings={}
        for label in (('1.1','base') if i%2==0 else ('base','1.1')):
            t=time.perf_counter()
            model=old if label=='1.1' else editor
            prev_review=r.get('reviews') if label=='1.1' else None
            v,counters=model.analyze(x,segments=r.get('segments'),pcm=pcm,reviews=prev_review)
            if counters.get('fallback') or counters.get('badTiming'):
                raise RuntimeError(f'Fallback at {i}')
            if label=='base':
                trace=counters
            timings[label]=round(1000*(time.perf_counter()-t),2)
            output[label]=v
            if prev_review:
                timings[label]+=sum(q.get('ms',0) for q in prev_review['rows'])
        reviews=r.get('reviews',{})
        if reviews.get('rows'):
            t=time.perf_counter()
            output['1.2'],trace=editor.analyze(x,segments=r['segments'],pcm=pcm,reviews=reviews)
            if trace.get('fallback') or trace.get('badTiming'):
                raise RuntimeError(f'Review error at {i}')
            timings['1.2']=round(1000*(time.perf_counter()-t)+reviews['ms'],2)
        else:
            output['1.2']=output['base']
            timings['1.2']=timings['base']
        item=controls['data'].get(str(i),dict(text='',ms=0))
        output['4B']=item['text']
        timings['4B']=item['ms']
        for k in times:
            times[k].append(timings[k])
        stats.update(trace)
        stats.update(called=int(trace.get('generated',0)>0),
                     different=int(norm(output['base'])!=norm(output['1.2'])),
                     recheckGain=int(norm(output['base'])!=norm(r['expected'])==norm(output['1.2'])),
                     recheckLoss=int(norm(output['base'])==norm(r['expected'])!=norm(output['1.2'])))
        if pcm:
            recorded.append(len(pcm)/32000)
        data.append(dict(suite=name,id=i+1,group=r['group'],input=x,expected=r['expected'],output=output,
                         spoken=r.get('speak') if name=='voice' else None,
                         exact={k:norm(v)==norm(r['expected']) for k,v in output.items()},
                         stats=trace,ms=timings,speaker=r.get('speaker'),audio=r.get('audio')))
    score={}
    for group in ['all',*dict.fromkeys(r['group'] for r in data)]:
        subset=[r for r in data if group=='all' or group==r['group']]
        score[group]={k:metrics(subset,k,norm) for k in data[0]['output']}
    report=dict(suite=name,model=editor.config['checkpoint'],engine=digest(Path(__file__).with_name('twelfth.py')),
                inputs=fingerprint,seconds=round(sum(recorded),3),summary=score,worker=controls['worker'],
                overlap=overlap,trace=stats,ms={k:round(median(v),2) for k,v in times.items()},rows=data if custom else [])
    if name=='pairs':
        report['reviewMs']=[s['reviews']['ms'] for s in examples if s['reviews']['rows']]
    report['pairs']={k:dict(won=sum(r['exact']['1.2'] and not r['exact'][k] for r in data),
                            lost=sum(not r['exact']['1.2'] and r['exact'][k] for r in data))
                    for k in ('1.1','4B')}
    (args.out/(name+'.json')).write_text(json.dumps(report,ensure_ascii=False,indent=2),'utf8')
    print(name,{k:(v['exact'],v['edits'],v['damage']) for k,v in score['all'].items()},stats['different'],flush=True)


if __name__=='__main__':
    p=argparse.ArgumentParser()
    for k in ('work','previous','model','bin','sayit','out'):
        p.add_argument(k,type=Path)
    p.add_argument('suite',choices=ALL)
    p.add_argument('--collect',action='store_true')
    evaluate(p.parse_args())
