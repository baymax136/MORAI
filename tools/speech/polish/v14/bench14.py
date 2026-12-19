"""Evaluate frozen editors on the same source strings. Do not export public speech transcripts."""
from controls14 import fingerprint,read
from pathlib import Path
from hashlib import sha256
import json,sys,time
from collections import Counter
from thirteenth import Editor as Baseline,digest
from fourteenth import Editor
from judge import letters
from bench5 import metrics
from contrast import key
from senses14 import held,PAIRS

def fingerprint_text(s):return sha256(letters(s).encode()).hexdigest()
def load(work,name,source,warm=False):
    bundle=read(work/(name+'-ctrl.json'))
    assert bundle['fingerprint']==fingerprint(bundle['drafts'])
    drafts=bundle['drafts'][source]
    ctl=bundle['control']
    if name=='text':
        extra=read(Path(__file__).with_name('challenge14.json'))
        for i,r in enumerate(extra):
            assert drafts[i]==r['input']
            if 'pair' in r:
                a,b=r['source'],r['target']
                known=any(y==b for y,*_ in PAIRS.get(a,()))
                assert r['group']==('词义库外' if not known else '词义模板留出' if held(a,b) else '词义训练覆盖')
            yield dict(r,control=ctl[source+str(i)]['text']),{},None
        return
    folder=work/name
    plan=read(folder/'plan.json')
    responses=read(folder/('warm.json' if warm else 'reviews.json'))
    assert bundle['fingerprint']==plan['hash']==responses['hash']
    for i,(text,record,info,res) in enumerate(zip(drafts,read(folder/'manifest.json'),plan['items'],responses['results'],strict=True)):
        raw=(folder/(record['code']+'.pcm')).read_bytes()
        assert res['sha']==record['sha256']==sha256(raw).hexdigest()
        options=dict(segments=[dict(text=text,start=0,end=len(raw)/32)],pcm=raw)
        review=res['alternatives'] if info[source] else None
        yield dict(input=text,expected=record['expected'],group=record['group'],control=ctl.get(source+str(i),{}).get('text',''),
                   audio=res['sha'],speaker=record.get('speaker')),options,review

def run(work,old,root):
    history=read(root/'training.json')
    previous=Baseline(old/'model')
    model=Editor(root/'model')
    # Ablation retains all new selection and inference logic while using the original generator.
    replay=Editor(root/'model')
    replay._model=previous.warm()
    previous.warm();model.warm()
    assert history['sha256']==model.config['checkpoint']
    seen={k:set() for k in ['train','dev']}
    for stage in ('meaning','paired'):
        for k,v in read(work/(stage+'-hashes.json')).items():seen[k].update(v)
    assert not seen['train']&seen['dev']
    # These historical manifests are collision filters, not training data.
    # Include both sides as one exclusion list when testing unseen sentences.
    seen['legacy']=set()
    for stage in ('language','phonetic'):
        for bank in read(work/(stage+'-hashes.json')).values():seen['legacy'].update(bank)
    for name,source,out in [('text','text','text'),('session14','small','natural'),('session14','large','upstream'),('read-test','small','read'),('read-test','large','large')]:
        trace=Counter()
        tr=Counter()
        cases=[]
        hashes=[]
        overlap=Counter()
        norm=key if name=='text' else letters
        raw=read(work/(name+'-ctrl.json'))
        for i,(case,kw,review) in enumerate(load(work,name,source)):
            x=case['input']
            for k,bank in seen.items():
                overlap[k]+=int(bool({fingerprint_text(x),fingerprint_text(case['expected'])}&bank))
            if 'audio' in case:hashes.append(case['audio'])
            if kw:assert bool(model.plan(kw['segments']))==bool(review)
            if review:
                for k in ('attempted','consumedMs','timedOut','extraMs'):tr[k]+=review[k]
                tr['complete']+=len(review['acoustic'])
            outputs=case['output']={'asr':x,'4B':case.pop('control')}
            for label,editor in [('1.3',previous),('oldWeights',replay),('base',model),('1.4',model)]:
                if label=='1.4' and not review:
                    outputs[label]=outputs['base']
                    trace.update(base_trace)
                    continue
                view=review if label in ('oldWeights','1.4') else None
                value,stats=editor.analyze(x,reviews=view,**kw)
                assert not any(stats.get(k) for k in ['fallback','proposalFallback','badTiming']),(name,i,label,stats)
                if label=='base':base_trace=stats
                if label=='1.4':trace.update(stats)
                outputs[label]=value
            case.update(id=i+1,exact={m:norm(v)==norm(case['expected']) for m,v in outputs.items()})
            if review:
                tr['changed']+=int(norm(outputs['1.4'])!=norm(outputs['base']))
                tr['gain']+=int(case['exact']['1.4'] and not case['exact']['base'])
                tr['loss']+=int(not case['exact']['1.4'] and case['exact']['base'])
            cases.append(case)
        assert len(cases)==(96 if name=='text' else 64)
        summary={}
        for group in ['all']+sorted({c['group'] for c in cases}):
            group_rows=[r for r in cases if group=='all' or r['group']==group]
            summary[group]={k:metrics(group_rows,k,norm) for k in cases[0]['output']}
            if name=='text':
                for k,m in summary[group].items():
                    pairs=[r for r in group_rows if 'pair' in r and r['input']!=r['expected']]
                    m.update(fixes=sum(r['exact'][k] for r in pairs),pairs=len(pairs),
                             complete=sum(all(z['exact'][k] for z in group_rows if z.get('pair')==r['pair']) for r in pairs))
        doc=dict(suite=out,model=history['sha256'],engine=digest(Path(__file__).with_name('fourteenth.py')),
                 inputs=raw['fingerprint'],worker=raw['worker'],backend=raw['backend'],audio=fingerprint(sorted(hashes)),
                 overlap=overlap,summary=summary,trace=trace,selective=tr,rows=cases if name=='text' else [])
        (root/(out+'.json')).write_text(json.dumps(doc,ensure_ascii=False,indent=2),'utf8')
        print(out,{k:(v['exact'],v['edits'],v['damage']) for k,v in summary['all'].items()},dict(overlap),dict(tr),flush=True)
if __name__=='__main__':run(*map(Path,sys.argv[1:]))
