"""Compare on common drafts. No recognition output or original audio in public reports."""
import sys,hashlib,time,json
from collections import Counter
from pathlib import Path
from judge import letters
from contrast import key
from controls14 import read,fingerprint
from fifteenth import Editor as Old
from sixteenth import Editor,digest
from stream16 import Editor as Stream
from bench5 import metrics
from session14 import letters as normalized

def samples(w,name,origin,ctrl):
    if name=='text':
        for i,r in enumerate(read(Path(__file__).with_name('challenge16.json'))):
            assert r['input']==ctrl['drafts'][i]
            yield r,{},None,str(i)
        return
    for j,kind in enumerate(('session16','read16') if name=='stress' else [name]):
        folder=w/kind
        evidence=read(folder/'evidence.json') if kind.endswith('16') else None
        for i,row in enumerate(read(folder/'manifest.json')):
            raw=(folder/(row['code']+'.pcm')).read_bytes()
            assert row['sha256']==hashlib.sha256(raw).hexdigest()
            ev=evidence[i] if evidence else None
            if ev:assert ev['i']==i and ev['sha']==row['sha256'] and ev['end']==len(raw)/32
            if name=='stress':
                if 'truncated' not in ev:continue
                q=ev['truncated']
                group=q['condition']
                code=str(j*32+i)
                x=ctrl['drafts'][int(code)]
                assert x==q['text']
            else:
                x=ctrl['drafts'][origin][i]
                code=origin+str(i)
                group=row['group']
            entry=dict(input=x,expected=row['expected'],group=group,audio=row['sha256'],seconds=row['seconds'])
            kw=dict(segments=[dict(text=x,start=0,end=len(raw)/32)],pcm=raw)
            yield entry,kw,ev['views'] if ev else None,code

def run(w,old,root,suites):
    stream=all(z.startswith('reserve16-') for z in suites)
    assert stream or not any(z.startswith('reserve16-') for z in suites)
    model=(Stream if stream else Editor)(root/'model',backend='cuda')
    prev=Old(old/'model')
    assert model.config['parent']==prev.config['checkpoint']
    model.warm();prev.warm();model.semantic.load();prev.semantic.load()
    assert model.semantic.provider.device=='cuda'
    held={k:set(v) for k,v in read(w/'aligned-hashes.json').items()}
    assert not held['train']&held['dev']
    def predict(obj,x,kw,views=None):
        result,trace=obj.analyze(x,reviews=views,**kw)
        assert not any(trace.get(k) for k in ('fallback','proposalFallback','badTiming','semanticFallback','backendFallback','staleAudio','streamFallback')),trace
        return result,trace
    for suite in suites:
        name,_,origin=suite.partition('-')
        ctrl=read(w/(name+'-ctrl.json'))
        assert ctrl['worker']['gpu'] and ctrl['fingerprint']==fingerprint(ctrl['drafts'])
        norm=key if name=='text' else letters
        overlap=Counter()
        trace=Counter()
        review=Counter()
        cases=[]
        audio=[]
        for i,(row,kw,views,code) in enumerate(samples(w,name,origin,ctrl)):
            x=row['input']
            for stage,reg in held.items():
                overlap[stage]+=int(any(hashlib.sha256(normalized(t).encode()).hexdigest() in reg for t in (x,row['expected'])))
            if 'audio' in row:audio.append(row['audio'])
            control=ctrl['control'].get(code,{}).get('text','')
            assert code in ctrl['control'] or not x.strip()
            output=row['output']={'asr':x,'4B':control}
            for label,editor in [('1.5',prev),('1.6',model)]:
                output[label],stats=predict(editor,x,kw)
                if label=='1.6':trace.update(stats)
            if views:
                for label,editor in [('1.5',prev),('1.6',model)]:
                    out,status=predict(editor,x,kw,views)
                    output[label+'+audio']=out
                    if label=='1.6':
                        review.update({k:v for k,v in status.items() if k in ('omissionChecks','omissionRestored',
                            'insideRestored','tailRestored','complexRestored','recoveredCharacters','acousticVeto','voiceRevision')})
                plan=model.plan(kw['segments'])
                chosen=bool(plan and views['extraMs']<=3800)
                output['selective']=output['1.6+audio'] if chosen else output['1.6']
                review['planned']+=bool(plan)
                review['completed']+=chosen
                review['additionalMs']+=views['extraMs'] if chosen else 0
                review['fullMs']+=views['extraMs']
                if plan:review[plan[0]['reason']]+=1
            row.update(id=i+1,exact={k:norm(v)==norm(row['expected']) for k,v in output.items()})
            cases.append(row)
        assert len(cases)==(96 if name=='text' else 80 if name in ('reserve16','session15','read15') else 64)
        summary={}
        for group in ['all']+sorted(set(x['group'] for x in cases)):
            rows=[r for r in cases if group=='all' or r['group']==group]
            summary[group]={label:metrics(rows,label,norm) for label in cases[0]['output']}
        doc=dict(suite=suite,model=model.config['checkpoint'],engine=digest(Path(__file__).with_name('stream16.py' if stream else 'sixteenth.py')),
            recovery=digest(Path(__file__).with_name('recovery16.py')),inputs=ctrl['fingerprint'],worker=ctrl['worker'],
            backend=ctrl.get('backend'),gpu=model.semantic.provider.name,overlap=overlap,trace=trace,review=review,
            audio=fingerprint(sorted(audio)),seconds=round(sum(x.get('seconds',0) for x in cases),3),
            summary=summary,rows=cases if name=='text' else [])
        if name.endswith('15'):
            prior=read(old/({('session15','small'):'natural',('session15','large'):'upstream',
                ('read15','small'):'read',('read15','large'):'large'}[name,origin]+'.json'))
            assert doc['inputs']==prior['inputs'] and doc['audio']==prior['audio']
            assert summary['all']['1.5']==prior['summary']['all']['1.5']
        (root/(suite+'.json')).write_text(json.dumps(doc,ensure_ascii=False,indent=2),'utf8')
        print(suite,{k:(v['exact'],v['edits'],v['damage']) for k,v in summary['all'].items()},dict(overlap),dict(review),flush=True)
if __name__=='__main__':run(*map(Path,sys.argv[1:4]),sys.argv[4:])
