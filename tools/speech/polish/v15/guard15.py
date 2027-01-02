"""Fixed critical fields and non-edit tests, shared seeds from 1.4."""
from pathlib import Path
from collections import Counter
import json,hashlib,sys
from stress import cases,LOCK
from contrast import key
from fifteenth import Editor
def stress(model):
    editor=Editor(model,threads=3)
    sample=list(cases(215007))
    stats=dict(distinct=len({x for _,x,_ in sample}),n=len(sample),
               casesSHA256=hashlib.sha256(json.dumps(sample,ensure_ascii=False).encode()).hexdigest(),suites={})
    cache={}
    for tag,x,y in sample:
        if x not in cache:
            value,trace=editor.analyze(x)
            if trace.get('fallback'):
                raise RuntimeError('Generator failed')
            cache[x]=value
        v=cache[x]
        stats['suites'].setdefault(tag,Counter()).update(n=1,preserved=int(LOCK.findall(x)==LOCK.findall(v)),
              exact=int(v==y if tag=='literal' else key(v)==key(y)))
    return stats



if __name__=='__main__':
    report=stress(Path(sys.argv[1]))
    print(report)
    assert report['n']==sum(x['preserved'] for x in report['suites'].values())
    Path(sys.argv[2]).write_text(json.dumps(report,indent=2),'utf8')
