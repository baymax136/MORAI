"""Blind comparisons. No personal data or speech references exported as text."""
from controls14 import fingerprint,read
from extra15 import get
from pathlib import Path
from hashlib import sha256
import json,sys,time
from collections import Counter
from fourteenth import Editor as Old
from fifteenth import Editor, digest
from judge import letters
from bench5 import metrics
from contrast import key
from senses14 import PAIRS
from bench14 import load as human,fingerprint_text
from data15 import blocked

def dataset(w,suite):
    if suite not in ('text','prior','spoken'):
        name='session15' if suite in ('natural','upstream') else 'read15'
        source='small' if suite in ('natural','read') else 'large'
        return read(w/(name+'-ctrl.json')),human(w,name,source,True)
    if suite=='text':
        raw=read(w/'text-ctrl.json')
        rows=read(Path(__file__).with_name('challenge15.json'))
        for r in rows:
            if 'pair' not in r:continue
            assert r['target'] not in PAIRS and r['source'] not in PAIRS
    else:
        raw=read(w/'extra-ctrl.json')
        rows=get(w,suite)
    assert raw['fingerprint']==fingerprint(raw['drafts'])
    assert raw['drafts'][suite]==[r['input'] for r in rows]
    return raw,((dict(row,control=raw['control'].get(suite+str(i),{}).get('text','')),{},None) for i,row in enumerate(rows))

def run(w,old,root,suites):
    previous=Old(old/'model')
    model=Editor(root/'model')
    history=read(root/'training.json')
    assert model.config['checkpoint']==history['sha256'] and previous.config['checkpoint']==model.config['editor14']
    previous.warm();model.warm();model.semantic.load()
    seen=read(w/'real-hashes.json')
    seen={k:set(v) for k,v in seen.items()}
    assert not seen['train']&seen['dev']
    for suite in suites:
        raw,examples=dataset(w,suite)
        public=suite in ['text','prior','spoken']
        norm=key if public else letters
        cases=[]
        overlap=Counter()
        trace=Counter()
        tr=Counter()
        hashes=[]
        for i,(entry,kw,review) in enumerate(examples):
            x=entry['input']
            for stage,bank in seen.items():
                overlap[stage]+=int(bool({fingerprint_text(x),fingerprint_text(entry['expected'])}&bank))
            if 'audio' in entry:
                hashes.append(entry['audio'])
                assert bool(model.plan(kw['segments']))==bool(review)
            result=entry['output']={'asr':x,'4B':entry.pop('control')}
            for label,editor in [('1.4',previous),('1.5',model)]:
                value,stats=editor.analyze(x,**kw)
                assert not any(stats.get(k) for k in ('fallback','proposalFallback','semanticFallback','badTiming')),(suite,i,label,stats)
                if label=='1.5':trace.update(stats)
                result[label]=value
            if public:
                # 1.5 semantic head alone. No calls to legacy sense families or fast path.
                result['open']=model.semantic.repair(x,Counter())
            else:
                if review:
                    for k in ('attempted','consumedMs','timedOut','extraMs'):tr[k]+=review[k]
                    tr['completed']+=len(review['acoustic'])
                    with_audio,status=model.analyze(x,**kw,reviews=review)
                    assert not any(status.get(k) for k in ('fallback','proposalFallback','semanticFallback','badTiming'))
                    tr['changed']+=int(norm(with_audio)!=norm(result['1.5']))
                    tr['omission']+=status.get('omissionRestored',0)
                else:with_audio=result['1.5']
                result['audio']=with_audio
            entry.update(id=i+1,exact={k:norm(v)==norm(entry['expected']) for k,v in result.items()})
            cases.append(entry)
        assert len(cases)==(96 if suite in ('text','prior') else 80)
        summary={}
        for group in ['all']+sorted({c['group'] for c in cases}):
            rows=[r for r in cases if group=='all' or r['group']==group]
            summary[group]={k:metrics(rows,k,norm) for k in cases[0]['output']}
            if suite in ('text','prior'):
                for k,m in summary[group].items():
                    pairs=[r for r in rows if 'pair' in r and r['input']!=r['expected']]
                    m.update(fixes=sum(r['exact'][k] for r in pairs),pairs=len(pairs),
                             complete=sum(all(z['exact'][k] for z in cases if z.get('pair')==r['pair']) for r in pairs))
        doc=dict(suite=suite,model=history['sha256'],engine=digest(Path(__file__).with_name('fifteenth.py')),
                 semantic=digest(Path(__file__).with_name('semantic15.py')),inputs=raw['fingerprint'],
                 worker=raw['worker'],backend=raw.get('backend'),audio=fingerprint(sorted(hashes)),
                 overlap=overlap,summary=summary,trace=trace,selective=tr,rows=cases if public else [])
        (root/(suite+'.json')).write_text(json.dumps(doc,ensure_ascii=False,indent=2),'utf8')
        print(suite,{k:(v['exact'],v['edits'],v['damage']) for k,v in summary['all'].items()},dict(overlap),dict(tr),flush=True)
if __name__=='__main__':run(*map(Path,sys.argv[1:4]),sys.argv[4:] or ['text','prior','spoken','natural','upstream','read','large'])
