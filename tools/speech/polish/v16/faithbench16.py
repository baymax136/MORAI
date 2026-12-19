"""Post-hoc sensitivity analysis. This style is not the frozen primary benchmark."""
from pathlib import Path
import json,sys,hashlib
from collections import Counter
from faithful16 import Editor
from bench5 import metrics
from judge import letters
from contrast import key
from controls14 import read
from equiv16 import neutral

def measure(w,root):
    editor=Editor(root/'model',backend='cuda')
    results={}
    for panel in ('reserve16','session16','read16','session15','read15','text'):
        meta=read(w/panel/'manifest.json') if panel!='text' else read(root/'text.json')['rows']
        inputs=read(w/(panel+'-ctrl.json'))
        for origin in (('small','large') if panel!='text' else ('',)):
            name=panel+'-'+origin if origin else panel
            rows=[]
            stats=Counter()
            for i,r in enumerate(meta):
                x=inputs['drafts'][origin][i] if origin else r['input']
                kw={}
                if origin:
                    raw=(w/panel/(r['code']+'.pcm')).read_bytes()
                    assert hashlib.sha256(raw).hexdigest()==r['sha256']
                    kw.update(pcm=raw,segments=[dict(start=0,end=len(raw)/32,text=x)])
                out,trace=editor.analyze(x,**kw)
                assert not any(trace.get(k) for k in ('badTiming','fallback','proposalFallback','semanticFallback'))
                stats.update(trace)
                rows.append(dict(input=x,expected=r['expected'],output={'faithful':out}))
            results[name]=dict(metrics=metrics(rows,'faithful',letters if origin else key),
                               normalized=metrics(rows,'faithful',neutral),stats=stats)
            print(name,results[name]['metrics'],flush=True)
    (root/'faithful.json').write_text(json.dumps(results,indent=2),'utf8')
if __name__=='__main__':measure(*map(Path,sys.argv[1:]))
