"""Controlled interrupted first pass; no reference, word boundaries, or transcript supplied to the editor."""
from pathlib import Path
from collections import Counter
import sys,hashlib,json
from controls14 import read,fingerprint
from fifteenth import Editor as Old
from stream16 import Editor
from sixteenth import digest
from bench5 import metrics
from judge import letters

def evaluate(w,old,root):
    prior=Old(old/'model')
    new=Editor(root/'model',backend='cuda')
    new.semantic.load()
    for panel in ['confirm','stress']:
        ctrl=read(w/(panel+'-ctrl.json'))
        assert ctrl['fingerprint']==fingerprint(ctrl['drafts']) and ctrl['worker']['gpu']
        cases=[]
        trace=Counter()
        for name in ['session16','read16']:
            folder=w/name
            records=read(folder/'manifest.json')
            expected_range=range(32,64) if panel=='confirm' else range(32)
            reviews=read(folder/('confirmation.json' if panel=='confirm' else 'evidence.json'))
            for i,ev in zip(expected_range,reviews[:32],strict=True):
                assert ev['i']==i
                r=records[i]
                x=ev['truncated']['text']
                k=len(cases)
                assert x==ctrl['drafts'][k]
                raw=(folder/(r['code']+'.pcm')).read_bytes()
                assert r['sha256']==hashlib.sha256(raw).hexdigest()==ev['sha']
                mode='tail' if i%2 else 'internal'
                z=dict(text=x,start=0,end=len(raw)/32,truncated=True,loss=mode)
                opts=dict(segments=[z],pcm=raw)
                views=ev['views']
                out={'asr':x,'4B':ctrl['control'].get(str(k),{}).get('text','')}
                for label,engine in [('1.5',prior),('1.6',new)]:
                    for suffix,evidence in [('',None),('+audio',views)]:
                        y,stats=engine.analyze(x,**opts,reviews=evidence)
                        assert not any(stats.get(v) for v in ('fallback','proposalFallback','badTiming','staleAudio',
                                 'backendFallback','semanticFallback','streamFallback')),stats
                        out[label+suffix]=y
                        if label=='1.6' and evidence:trace.update(stats)
                enabled=bool(new.plan([z]))
                ready=enabled and views['extraMs']<=3800
                out['selective']=out['1.6+audio'] if ready else out['1.6']
                trace.update(planned=enabled,completed=ready,extraMs=views['extraMs'] if ready else 0)
                cases.append(dict(group=mode,expected=r['expected'],input=x,output=out,audio=r['sha256']))
        assert len(cases)==64
        summary={}
        for group in ['all','tail','internal']:
            group_cases=[x for x in cases if group=='all' or x['group']==group]
            summary[group]={label:metrics(group_cases,label,letters) for label in cases[0]['output']}
        if panel=='stress':
            oldstats=read(root/'stress.json')['summary']['all']
            for k in ['asr','4B','1.5','1.6','1.5+audio']:assert summary['all'][k]==oldstats[k]
        doc=dict(suite=panel,model=new.config['checkpoint'],engine=digest(Path(__file__).with_name('stream16.py')),
            recovery=digest(Path(__file__).with_name('loss16.py')),inputs=ctrl['fingerprint'],worker=ctrl['worker'],
            trace=trace,summary=summary,audio=fingerprint(sorted(r['audio'] for r in cases)))
        (root/('loss-'+panel+'.json')).write_text(json.dumps(doc,ensure_ascii=False,indent=2),'utf8')
        print(panel,{k:(v['exact'],v['edits'],v['worse']) for k,v in summary['all'].items()},dict(trace),flush=True)
if __name__=='__main__':evaluate(*map(Path,sys.argv[1:]))
