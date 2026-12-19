"""Select between two stages on a predeclared development set. Check decisions before and
after storage compression, independently from sentence-level ASR evaluation."""
from pathlib import Path
from collections import Counter
import json,sys,hashlib
import torch
from data15 import load,save,populate,examples,SEED,Index
from net15 import Corrector
if "--final" in sys.argv:
    from semantic15 import Semantic
else:
    from selection15 import Semantic
from safetensors.torch import load_file
from phonetic13 import clean

@torch.no_grad()
def measure(w,folder):
    cfg=load(folder/'generator.json')
    stage=cfg['adaptation']
    vocab=load(folder/'characters.json')
    model=Corrector(len(vocab))
    model.load_state_dict(load_file(w/(stage+'.safetensors')))
    model.eval().cuda()
    torch.backends.cuda.matmul.allow_tf32=False
    cases,_,registry,counts,exclude=populate(w,vocab,False)
    registry={k:set(v) for k,v in registry.items()}
    samples,_=examples(cases,[],vocab,exclude,'dev',SEED+10,8,registry)
    inv={i:s for s,i in vocab.items()}
    selected=[]
    seen=set()
    for x,y in samples:
        if 1 in x+y:continue
        key=(tuple(y),x==y)
        if key in seen:continue
        seen.add(key)
        selected.append((''.join(inv[v] for v in seq[1:-1]) for seq in (x,y)))
    index=Index(w/'readings.gz')
    class GPU(Semantic):
        def load(self):return self
        def predict(self,rows):
            return model(torch.tensor(rows,device='cuda'))[:,1:-1].cpu().numpy()
    before=GPU(folder,cfg,3,index)
    before.vocab, before.inv=vocab,inv
    after=Semantic(folder,cfg,3,index)
    stats=Counter()
    trace=Counter()
    for x,y in selected:
        a=before.repair(x,Counter())
        local=Counter()
        b=after.repair(x,local)
        trace.update(local)
        stats.update(n=1,matching=int(a==b),fullExact=int(a==y),storedExact=int(b==y),
                     gains=int(x!=y and b==y),harm=int(x==y and b!=y),
                     fullHarm=int(x==y and a!=y),initiallyCorrect=int(x==y),
                     badEdits=int(b!=x and b!=y),fullChanges=int(a!=x),changes=int(x!=b))
    score=stats['gains']-4*stats['harm']-stats['badEdits']
    result=dict(stage=stage,sha256=cfg['checkpoint'],counts=stats,score=score,trace=trace)
    print(result,flush=True)
    save(w/('quantization.json' if '--final' in sys.argv else stage+'-dev.json'),result)
if __name__=='__main__':measure(*map(Path,sys.argv[1:3]))
