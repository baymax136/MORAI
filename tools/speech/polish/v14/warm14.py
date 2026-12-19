"""Measure a resident ASR separately from the cold-start schedule. No samples carried between runs."""
from bench14 import read,load,metrics,letters,Editor
from pathlib import Path
from collections import Counter
import json,sys

def check(work,root):
    engine=Editor(root/'model')
    panels={}
    for name,source,suite in [('session14','small','natural'),('session14','large','upstream'),('read-test','small','read'),('read-test','large','large')]:
        totals=Counter()
        traces=Counter()
        scored=[]
        for item,kw,review in load(work,name,source,True):
            if not review:continue
            assert engine.plan(kw['segments'])
            x=item['input']
            for key in ('timedOut','extraMs','attempted','consumedMs'):totals[key]+=review[key]
            totals['complete']+=len(review['acoustic'])
            plain,_=engine.analyze(x,**kw)
            revised,flags=engine.analyze(x,reviews=review,**kw)
            assert not flags.get('fallback') and not flags.get('proposalFallback')
            traces.update(flags)
            item['output']=dict(plain=plain,warm=revised)
            scored.append(item)
        subset={k:metrics(scored,k,letters) for k in ('plain','warm')} if scored else {}
        original=read(root/(suite+'.json'))
        assert original['model']==engine.config['checkpoint']
        base=original['summary']['all']['base']
        panel=dict(loadMs=read(work/name/'warm.json')['loadMs'],trace=traces,selection=totals,subset=subset)
        for key in ('edits','exact','damage'):
            panel[key]=base[key]+(subset['warm'][key]-subset['plain'][key] if scored else 0)
        panels[suite]=panel
        print(suite,dict(totals),panel['exact'],panel['edits'],traces.get('confirmedDuplicate',0),flush=True)
    (root/'warm.json').write_text(json.dumps(dict(model=engine.config['checkpoint'],panels=panels),indent=2),'utf8')

if __name__=='__main__':check(*map(Path,sys.argv[1:]))
