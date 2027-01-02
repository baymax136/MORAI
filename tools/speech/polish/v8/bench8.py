"""Paired offline comparisons. No microphone recording passes through this evaluator."""
from pathlib import Path
from collections import Counter
from hashlib import sha256
from statistics import median
import argparse
import json
import time
from bench5 import metrics
from bench6 import panel
from contrast import key
from judge import letters
from engine import Editor as Previous,digest
from recordings import select
from compare import sayit

ALL=('break','cross','field','text','voice','natural','verbatim','hold')
SIZES=dict(zip(ALL,(64,56,64,64,64,64,64,32)))


def read(path):
    return json.loads(path.read_text('utf8'))


def rows(work,name):
    if name in ('natural','verbatim'):
        folder=work/'natural'
        records=read(folder/'manifest.json')
        if name=='verbatim':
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
        lines=read(Path(__file__).with_name('fresh8.json'))
        base=[dict(input=p[0],expected=p[-1],group=g) for g,pairs in lines.items() for p in pairs]
        if name=='text':
            return base
    if name=='field':
        # First 64 clips from the pinned, shuffled reader panel. Keep the same
        # prefix whether ASR checkpointed a longer run or decoded the full set.
        from field import examples
        path=work/'field'
        refs={v:k for k,v in examples(path).items()}
        original=read(path/'manifest.json')[:64]
        rows=read(path/('asr.json' if (path/'asr.json').exists() else 'asr.partial.json'))[:64]
        if [{k:v for k,v in p.items() if k!='text'} for p in rows]!=original:
            raise ValueError('Unexpected utterance')
        base=[]
        for i,p in enumerate(rows):
            raw=path/f'{i}.pcm'
            if digest(raw)!=p['sha256'] or p['i']!=i:
                raise ValueError('Unverified waveform')
            base.append(dict(input=p['text'],expected=refs[p['wav']],path=raw,group='朗读',
                segments=[dict(start=0,end=raw.stat().st_size/32,text=p['text'])],audio=p['sha256']))
        return base
    if name=='break':
        base=panel(work,name)
        orig=work/'break-test'
        entries=[]
        for s in read(orig/'asr.json'):
            i=s['i']
            entries.append((orig/f'{i}.pcm',s['sha256'],s['text']))
        for obj,(path,sha,text) in zip(base,entries,strict=True):
            if text!=obj['input'] or digest(path)!=sha:
                raise ValueError('PCM mismatch')
            obj.update(path=path,segments=[dict(start=0,end=path.stat().st_size/32,text=text)],audio=sha,group=name)
        return base
    path=work/name
    data=read(path/'asr.json')
    if name=='hold':
        from field import examples
        manifest=read(work/'field/remaining/manifest.json')
        refs={v:k for k,v in examples(work/'field').items()}
        base=[]
        for i,s in enumerate(data):
            row=manifest[(17+53*i)%221]
            if row['sha256']!=s['source']:
                raise ValueError('Reordered hold-out audio')
            base.append(dict(expected=refs[row['wav']],group='正常切段' if i>=20 else '中断重说',reviews=s['reviews']))
    if name=='cross':
        refs=select(work,'test')
        manifest=read(work/'pcm-test/manifest.json')
        base=[]
        for i,s in enumerate(data):
            row=manifest[((i+96)*37+23)%128]
            if row['sha256']!=s['source']:
                raise ValueError('Reordered samples')
            base.append(dict(expected=refs[row['wav']],group='正常切段' if i>=32 else '中断重说',reviews=s['reviews']))
    for i,(obj,s) in enumerate(zip(base,data,strict=True)):
        pcm=path/f'{i}.pcm'
        if s['i']!=i or digest(pcm)!=s['sha256'] or pcm.stat().st_size!=s['bytes']:
            raise ValueError('Unexpected waveform')
        if name=='voice' and s['key']!=sha256(obj['input'].encode()).hexdigest():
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
    if controls['sha']!=fingerprint:
        raise ValueError('Input mismatch')
    from eighth import Editor
    old=Previous(args.previous/'model')
    old.warm()
    editor=Editor(args.model)
    editor.warm()
    editor.polish('如果天气，如果天气很差就待在家里。')
    custom=name in ('text','voice')
    norm=key if custom else letters
    stats=Counter()
    times={k:[] for k in ['0.7','base','0.8','4B']}
    data=[]
    recorded=[]
    overlap=Counter()
    sources={stage+'-'+s:set(keys) for stage in ('language','audio')
             for s,keys in read(work/(stage+'-hashes.json')).items()}
    prev=args.previous
    hist=[r for f in ('text','voice') for r in read(prev/(f+'.json'))['rows']]
    sources['oldExamples']={sha256(letters(x).encode()).hexdigest() for r in hist for x in (r['input'],r['expected'])}
    for i,r in enumerate(examples):
        x=r['input']
        pcm=r['path'].read_bytes() if 'path' in r else None
        case={sha256(letters(t).encode()).hexdigest() for t in [x,r['expected']]}
        for k,s in sources.items():
            overlap[k]+=int(bool(case&s))
        output={'asr':x}
        timings={}
        for label in (('0.7','base') if i%2==0 else ('base','0.7')):
            t=time.perf_counter()
            model=old if label=='0.7' else editor
            v,counters=model.analyze(x,segments=r.get('segments'),pcm=pcm)
            if counters.get('fallback') or counters.get('badTiming'):
                raise RuntimeError(f'Fallback at {i}')
            if label=='base':
                trace=counters
            timings[label]=round(1000*(time.perf_counter()-t),2)
            output[label]=v
        reviews=r.get('reviews',{})
        if reviews.get('rows'):
            t=time.perf_counter()
            output['0.8'],trace=editor.analyze(x,segments=r['segments'],pcm=pcm,reviews=reviews)
            if trace.get('fallback') or trace.get('badTiming'):
                raise RuntimeError(f'Review error at {i}')
            timings['0.8']=round(1000*(time.perf_counter()-t)+reviews['ms'],2)
        else:
            output['0.8']=output['base']
            timings['0.8']=timings['base']
        item=controls['data'].get(str(i),dict(text='',ms=0))
        output['4B']=item['text']
        timings['4B']=item['ms']
        for k in times:
            times[k].append(timings[k])
        stats.update(trace)
        stats.update(called=int(trace.get('generated',0)>0),
                     different=int(norm(output['base'])!=norm(output['0.8'])),
                     recheckGain=int(norm(output['base'])!=norm(r['expected'])==norm(output['0.8'])),
                     recheckLoss=int(norm(output['base'])==norm(r['expected'])!=norm(output['0.8'])))
        if pcm:
            recorded.append(len(pcm)/32000)
        data.append(dict(suite=name,id=i+1,group=r['group'],input=x,expected=r['expected'],output=output,
                         exact={k:norm(v)==norm(r['expected']) for k,v in output.items()},
                         stats=trace,ms=timings,speaker=r.get('speaker'),audio=r.get('audio')))
    score={}
    for group in ['all',*dict.fromkeys(r['group'] for r in data)]:
        subset=[r for r in data if group=='all' or group==r['group']]
        score[group]={k:metrics(subset,k,norm) for k in data[0]['output']}
    report=dict(suite=name,model=editor.config['checkpoint'],engine=digest(Path(__file__).with_name('eighth.py')),
                inputs=fingerprint,seconds=round(sum(recorded),3),summary=score,worker=controls['worker'],
                overlap=overlap,trace=stats,ms={k:round(median(v),2) for k,v in times.items()},rows=data if custom else [])
    if name in ('cross','hold'):
        report['reviewMs']=[s['reviews']['ms'] for s in examples if s['reviews']['rows']]
    (args.out/(name+'.json')).write_text(json.dumps(report,ensure_ascii=False,indent=2),'utf8')
    print(name,{k:(v['exact'],v['edits'],v['damage']) for k,v in score['all'].items()},stats['different'],flush=True)


if __name__=='__main__':
    p=argparse.ArgumentParser()
    for k in ('work','previous','model','bin','sayit','out'):
        p.add_argument(k,type=Path)
    p.add_argument('suite',choices=ALL)
    p.add_argument('--collect',action='store_true')
    evaluate(p.parse_args())
