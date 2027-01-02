"""Warm end-to-end text speed. Include CPU semantic fallback and actual CUDA dispatch."""
import sys,math,time,json,statistics
from pathlib import Path
from argparse import Namespace
from collections import Counter
from compare import sayit
from fifteenth import Editor as Old
from sixteenth import Editor
from controls14 import read
import torch

def stat(v):
    return dict(n=len(v),medianMs=round(statistics.median(v),2),p95Ms=round(sorted(v)[math.ceil(.95*len(v))-1],2))

def run(w,old,root,binary,say):
    rows=read(root/'text.json')['rows']
    assert len(rows)==96
    models={'1.5':Old(old/'model',4),'cpu':Editor(root/'model',4,'cpu'),'cuda':Editor(root/'model',4,'cuda')}
    timings={k:[] for k in [*models,'4B']}
    layer={k:[] for k in ['cpu','cuda']}
    mismatch=Counter();cold={}
    for k,m in models.items():
        t=time.perf_counter()
        m.warm()
        m.semantic.load()
        m.polish('明天去儿童医看病。')
        cold[k]=round((time.perf_counter()-t)*1000)
    cuda=models['cuda'].semantic.provider
    assert cuda.device=='cuda' and models['cpu'].semantic.provider.device=='cpu'
    torch.cuda.reset_peak_memory_stats()
    sequences=0
    for i,r in enumerate(rows):
        x=r['input']
        order=list(models) if i%2 else list(models)[::-1]
        for k in order:
            t=time.perf_counter()
            value,stats=models[k].analyze(x)
            timings[k].append((time.perf_counter()-t)*1000)
            assert not any(stats.get(z) for z in ('fallback','proposalFallback','semanticFallback','backendFallback'))
            if k=='cuda':sequences+=int(stats.get('semanticWindows',0)>0)
            mismatch[k]+=int(value!=r['output']['1.5' if k=='1.5' else '1.6'])
        for k in order:
            if k=='1.5':continue
            m=models[k].semantic
            tokens=m.encode(x)
            t=time.perf_counter()
            m.hidden([tokens])
            layer[k].append((time.perf_counter()-t)*1000)
    gpuPeak=torch.cuda.max_memory_allocated()
    res,worker=sayit(Namespace(sayit=say,bin=binary,repeat=1,score_empty=True),'4B',
        {str(i):r['input'] for i,r in enumerate(rows)},target_lang='中文')
    assert worker['gpu'] and cuda.failures==0
    for i,r in enumerate(rows):
        got=res[str(i)]
        timings['4B'].append(got['ms'])
        mismatch['4B']+=int(got['text']!=r['output']['4B'])
    doc=dict(cpuThreads=4,worker=worker,backend=cuda.name,peakAllocated=gpuPeak,used=sequences,warmUpMs=cold,
        text={k:stat(v) for k,v in timings.items()},encoder={k:stat(v) for k,v in layer.items()},outputChanges=mismatch)
    print(doc,flush=True)
    (root/'runtime-bench.json').write_text(json.dumps(doc,indent=2),'utf8')
if __name__=='__main__':run(*map(Path,sys.argv[1:]))
