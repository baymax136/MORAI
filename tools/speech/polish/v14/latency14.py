"""One warm local processing pass on the fixed 96 inputs, alternating CPU model order."""

from pathlib import Path
import argparse, statistics, math, json, time
from argparse import Namespace
from compare import sayit
from fourteenth import Editor
from thirteenth import Editor as Old


def measure(root,previous,binary,say):
    rows=json.loads((root/'text.json').read_text('utf8'))['rows']
    assert len(rows)==96
    models={'1.3':Old(previous/'model',4),'1.4':Editor(root/'model',4)}
    ms={k:[] for k in [*models,'4B']}
    diff={k:0 for k in ms}
    for m in models.values():
        m.warm()
        m.polish('你可以，你可以一会再过来。')
    for i,r in enumerate(rows):
        for k in (list(models) if i%2 else list(models)[::-1]):
            start=time.perf_counter()
            v=models[k].polish(r['input'])
            ms[k].append((time.perf_counter()-start)*1000)
            if v!=r['output'][k]:diff[k]+=1
    args=Namespace(sayit=say,bin=binary,repeat=1,score_empty=True)
    results,worker=sayit(args,'4B',{str(i):r['input'] for i,r in enumerate(rows)},target_lang='中文')
    for i,r in enumerate(rows):
        hit=results[str(i)]
        ms['4B'].append(hit['ms'])
        if hit['text']!=r['output']['4B']:diff['4B']+=1
    stats={k:dict(n=len(v),medianMs=round(statistics.median(v),2),p95Ms=round(sorted(v)[math.ceil(.95*len(v))-1],2)) for k,v in ms.items()}
    print(stats,diff)
    (root/'runtime-bench.json').write_text(json.dumps(dict(cpuThreads=4,worker=worker,text=stats,outputChanges=diff),indent=2),'utf8')

if __name__=='__main__':
    p=argparse.ArgumentParser()
    for name in ('root','previous','binary','say'):
        p.add_argument(name,type=Path)
    a=p.parse_args()
    measure(a.root,a.previous,a.binary,a.say)
