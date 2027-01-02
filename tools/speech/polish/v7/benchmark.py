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
from engine import Editor,digest
from recordings import select
from compare import sayit

ALL=('break','paired','field','text','voice','follow')
SIZES=dict(zip(ALL,(64,48,349,80,80,48)))


def read(path):
    return json.loads(path.read_text('utf8'))


def rows(work,name):
    if name in ('text','voice'):
        lines=read(Path(__file__).with_name('fresh.json'))
        base=[dict(input=p[0],expected=p[-1],group=g) for g,pairs in lines.items() for p in pairs]
        if name=='text':
            return base
    if name in ('field','break'):
        base=panel(work,name)
        orig=work/('field' if name=='field' else 'break-test')
        entries=[]
        for path in ([orig,orig/'remaining'] if name=='field' else [orig]):
            for s in read(path/'asr.json'):
                i=s['i']
                entries.append((path/f'{i}.pcm',s['sha256'],s['text']))
        for obj,(path,sha,text) in zip(base,entries,strict=True):
            if text!=obj['input'] or digest(path)!=sha:
                raise ValueError('PCM mismatch')
            obj.update(path=path,segments=[dict(start=0,end=path.stat().st_size/32,text=text)],audio=sha,group=name)
        return base
    path=work/name
    data=read(path/'asr.json')
    if name in ('paired','follow'):
        refs=select(work,'test')
        manifest=read(work/'pcm-test/manifest.json')
        base=[]
        for i,s in enumerate(data):
            row=manifest[((i+(48 if name=='follow' else 0))*37+23)%128]
            if row['sha256']!=s['source']:
                raise ValueError('Reordered samples')
            base.append(dict(expected=refs[row['wav']],group=name))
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
    if len(examples)!=SIZES[name] or any(not x['input'] for x in examples):
        raise ValueError('Missing evaluation rows')
    # Submit only fixed input drafts, with no per-case demonstrations.
    inputs={str(i):r['input'] for i,r in enumerate(examples)}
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
    editor=Editor(args.model)
    editor.warm()
    editor.polish('如果天气，如果天气很差就待在家里。')
    custom=name in ('text','voice')
    norm=key if custom else letters
    stats=Counter()
    times={k:[] for k in ['0.6','plain','0.7','4B']}
    data=[]
    recorded=[]
    overlap=Counter()
    sources={stage+'-'+s:set(keys) for stage in ('language','audio')
             for s,keys in read(work/(stage+'-hashes.json')).items()}
    prev=args.previous
    hist=[r for f in ('benchmark','reserve') for r in read(prev/(f+'.json'))['rows']]
    sources['oldExamples']={sha256(letters(x).encode()).hexdigest() for r in hist for x in (r['input'],r['expected'])}
    for i,r in enumerate(examples):
        x=r['input']
        pcm=r['path'].read_bytes() if 'path' in r else None
        case={sha256(letters(t).encode()).hexdigest() for t in [x,r['expected']]}
        for k,s in sources.items():
            overlap[k]+=int(bool(case&s))
        output={'asr':x}
        timings={}
        for label in (('0.6','plain','0.7') if i%2==0 else ('0.7','plain','0.6')):
            if label=='plain' and not pcm and '0.7' in output or label=='0.7' and not pcm and 'plain' in output:
                other='plain' if label=='0.7' else '0.7'
                output[label]=output[other]
                timings[label]=timings[other]
                continue
            t=time.perf_counter()
            if label=='0.6':
                v=editor.fast.polish(x)
            else:
                timed=label=='0.7' and pcm
                v,counters=editor.analyze(x,segments=r.get('segments') if timed else None,pcm=pcm if timed else None)
                if counters.get('fallback') or counters.get('badTiming'):
                    raise RuntimeError(f'Fallback at {i}')
                if label=='0.7' or not pcm:
                    trace=counters
            timings[label]=round(1000*(time.perf_counter()-t),2)
            output[label]=v
        item=controls['data'][str(i)]
        output['4B']=item['text']
        timings['4B']=item['ms']
        for k in times:
            times[k].append(timings[k])
        stats.update(trace)
        stats.update(called=int(trace.get('generated',0)>0),
                     different=int(norm(output['plain'])!=norm(output['0.7'])),
                     timingGain=int(norm(output['plain'])!=norm(r['expected'])==norm(output['0.7'])),
                     timingLoss=int(norm(output['plain'])==norm(r['expected'])!=norm(output['0.7'])))
        if pcm:
            recorded.append(len(pcm)/32000)
        data.append(dict(suite=name,id=i+1,group=r['group'],input=x,expected=r['expected'],output=output,
                         exact={k:norm(v)==norm(r['expected']) for k,v in output.items()},
                         stats=trace,ms=timings,speaker=r.get('speaker'),audio=r.get('audio')))
    score={}
    for group in ['all',*dict.fromkeys(r['group'] for r in data)]:
        subset=[r for r in data if group=='all' or group==r['group']]
        score[group]={k:metrics(subset,k,norm) for k in data[0]['output']}
    report=dict(suite=name,model=editor.config['checkpoint'],engine=digest(Path(__file__).with_name('engine.py')),
                inputs=fingerprint,seconds=round(sum(recorded),3),summary=score,worker=controls['worker'],
                overlap=overlap,trace=stats,ms={k:round(median(v),2) for k,v in times.items()},rows=data if custom else [])
    (args.out/(name+'.json')).write_text(json.dumps(report,ensure_ascii=False,indent=2),'utf8')
    print(name,{k:(v['exact'],v['edits'],v['damage']) for k,v in score['all'].items()},stats['different'],flush=True)


if __name__=='__main__':
    p=argparse.ArgumentParser()
    for k in ('work','previous','model','bin','sayit','out'):
        p.add_argument(k,type=Path)
    p.add_argument('suite',choices=ALL)
    p.add_argument('--collect',action='store_true')
    evaluate(p.parse_args())
