"""Per-occurrence audit on the 1,656 original validation turns.

Temporal AP on the complete vocabulary measures detection, including
obvious words already present in the draft. Also count *unexplained*
peaks. A peak within four frames of any reference occurrence that was
not wholly dropped is set aside. Nearby references are not evidence for
a new insertion. These are word detections, never transcript corrections.
"""
from pathlib import Path
from collections import Counter
import argparse,random
import torch
from torch.nn import functional as F
from safetensors.torch import load_file
from field19 import digest,load,save,fingerprint
from voicefit19 import examples,batches,metrics
from voicedata19 import locations
from voicing19 import Voicing
from weights19 import TAPS


def shared(rows,labels):
    complete=[]
    rare=[]
    for score,options in rows:
        complete.append((score,options))
        if not any(not was for _,was in options):
            rare.append((score,options))
    total=sum(labels.values())
    missing=labels[1]
    return dict(full=metrics(complete,total,missing),rare=metrics(rare,missing,missing))


@torch.inference_mode()
def evaluate(model,iterator,teacher):
    net=Voicing().cuda().eval()
    net.load_state_dict(load_file(str(model)),strict=True)
    peaks=[]
    items=[]
    counts=Counter()
    offset=0
    for x,mask,labels,lengths in iterator:
        scores=net(x,mask).masked_fill(~mask[:,:,None],-1.e4)
        high=F.max_pool1d(scores.transpose(1,2),7,1,3).transpose(1,2)
        chosen=((scores==high)&(scores>=-3.))
        for (b,t,k),s in zip(chosen.nonzero().cpu().tolist(),scores[chosen].cpu().tolist(),strict=True):
            o=sorted((abs(t-pos),(offset+b,i),drop)for i,(word,pos,ok,num,drop)in enumerate(labels[b])
                     if word==k and abs(t-pos)<=4)
            peaks.append((s,[(key,drop)for _,key,drop in o]))
        for b,entries in enumerate(labels):
            for j,(word,t,reliable,missed,absent)in enumerate(entries):
                counts[absent]+=1
                if absent:
                    p=float(scores[b,max(0,t-4):t+5,word].max())
                    items.append((offset+b,j,word,t,reliable,missed,round(p,4)))
        offset+=len(lengths)
    stats=shared(peaks,counts)
    assert stats['full']==teacher
    thresholds={}
    for key in ('80','90','95','98','99'):
        bound=teacher['at'].get(key)
        if bound:
            thresholds[key]=dict(hits=bound['recalled'],unexplained=sum(
                score>=bound['logit'] and not options for score,options in peaks))
    return dict(validation=stats,locations=items,atPrecision=thresholds)


def run(work,parent,folder):
    torch.set_num_threads(2)
    torch.cuda.set_per_process_memory_fraction(.20)
    labels,metadata=locations(work,parent)
    info=load(folder/'train.json')
    f=folder/'voicing.safetensors'
    assert info['levels']==list(TAPS) and info['weights']==digest(f)
    assert info['complete'] and info['counts']==metadata['totals']
    assert info['source']==digest(work/'wordpath/registry.json')
    parts=examples(work,labels,False)
    history=max(info['history'],key=lambda z:z['ap'])
    expect={k:history[k]for k in ('ap','n','missing','at')}
    study=evaluate(f,batches(parts,'validation',random.Random(0)),expect)
    return dict(**study,head=info['weights'],training=digest(folder/'train.json'),
                inputs=fingerprint(metadata['proof']),script=digest(Path(__file__)))


if __name__=='__main__':
    assert __debug__
    p=argparse.ArgumentParser()
    p.add_argument('work',type=Path)
    p.add_argument('parent',type=Path)
    p.add_argument('tag')
    a=p.parse_args()
    score=run(a.work,a.parent,a.work/a.tag)
    dest=a.work/a.tag/'held.json'
    if dest.is_file():
        assert load(dest)==score
    else:
        save(dest,score)
    print(a.tag,score['validation']['rare'],score['atPrecision'],flush=True)

