"""Fine tune the fixed 0.3 model for conversational repairs. No change to the graph."""
import argparse
import json
import math
from pathlib import Path
from random import Random
import time

import torch
from torch.nn import functional as F
from safetensors.torch import load_file, save_file

from codec import MARKS
from network import Polish
from refit import sha, assess
from train import dataset, distinct_rows, fetch
from selfrepair import generate

SEED=196301
COUNT=40400
PARENT="abcf9904f3a83ecda993e3c808ca0bfd56790e79f1713ddc938f982286798c59"
VOCAB="ef5b8dcf1a8823c0acbe990c6c35b8137114857625b55ef96bd105840c9c7cd1"


def train(base,parent,work,epochs=4,batch=80):
    fetch(base,False,True)
    start=time.monotonic()
    ptr=parent/"MORAI-Polish-0.3.safetensors"
    vocab=parent/"model/vocab.json"
    if sha(ptr)!=PARENT or sha(vocab)!=VOCAB:
        raise ValueError("Expected original 0.3 files")
    spec=json.loads(vocab.read_text("utf8"))
    prior=json.loads((parent/"model/training.json").read_text("utf8"))
    recipe=dict(prior["recipe"])
    for name,digest in recipe.items():
        if Path(name).name!=name or sha(Path(__file__).with_name(name),True)!=digest:
            raise ValueError("Training dependency changed: "+name)
    for name in ("selfrepair.py","retune.py"):
        recipe[name]=sha(Path(__file__).with_name(name),True)
    if not torch.cuda.is_available() or not torch.cuda.is_bf16_supported():
        raise ValueError("CUDA BF16 support required")
    torch.manual_seed(SEED)
    torch.set_num_threads(4)
    rng=Random(SEED)
    tags={x:i for i,x in enumerate(spec["actions"])}
    seen=set()
    validation=list(distinct_rows(generate(base/"dev.tsv",SEED+1,2480,True),seen))
    rows=list(distinct_rows(generate(base/"train.tsv",SEED,COUNT),seen))
    if {item[2] for row in rows for item in row}-set(tags):
        raise ValueError("Unexpected edit classes")
    trainset,dev=(dataset(s,spec["vocab"],tags) for s in (rows,validation))
    original=load_file(str(ptr))
    net=Polish.restore(original,spec["vocab"],len(tags)).cuda()
    net.words.requires_grad_(False)
    core=[]
    heads=[]
    for name,p in net.named_parameters():
        if p.requires_grad:
            (core if name.startswith(("layers.","bias","final")) else heads).append(p)
    optimizer=torch.optim.AdamW([dict(params=core,lr=7e-6),dict(params=heads,lr=.00011)],fused=True,weight_decay=.005)
    weights=torch.tensor([1.,1.22]+[2.65]*(len(tags)-2),device="cuda")
    buckets={}
    for i,row in enumerate(rows):
        buckets.setdefault(math.ceil(len(row)/16)*16,[]).append(i)
    meta=dict(release="0.4",base=prior["base"],parent="MORAI-Polish-0.3",parentSHA256=PARENT,
              device=torch.cuda.get_device_name(),torch=torch.__version__,train=len(rows),dev=len(validation),
              seed=SEED,batch=batch,requested=COUNT,epochs=epochs,actions=len(tags),retainedActions=len(tags),
              weights=sum(p.numel() for p in net.parameters()),tuned=sum(p.numel() for p in net.parameters() if p.requires_grad),
              recipe=recipe,trace=[])
    print(meta["device"],"train",len(rows),"dev",len(validation),flush=True)
    best=-1e9
    for epoch in range(epochs+1):
        if epoch:
            net.train()
            schedule=[]
            for width,indices in buckets.items():
                rng.shuffle(indices)
                schedule.extend((width,indices[i:i+batch]) for i in range(0,len(indices),batch))
            rng.shuffle(schedule)
            for width,indices in schedule:
                x,m,y,z=trainset[indices,:,:width].unbind(1)
                optimizer.zero_grad(set_to_none=True)
                with torch.autocast("cuda",dtype=torch.bfloat16):
                    a,b=net(x,m).split([len(tags),len(MARKS)],-1)
                    loss=F.cross_entropy(a.flatten(0,1),y.flatten(),weights)+.36*F.cross_entropy(b.flatten(0,1),z.flatten())
                loss.backward()
                torch.nn.utils.clip_grad_norm_(net.parameters(),1.,error_if_nonfinite=True)
                optimizer.step()
        result=assess(net,dev,len(tags),batch)
        score=.35*result["editF1"]+.36*result["fixExact"]+.29*result["cleanExact"]-6*result["copyError"]
        result.update(epoch=epoch,score=score,seconds=round(time.monotonic()-start,2))
        meta["trace"].append(result)
        print(json.dumps(result),flush=True)
        if score>best:
            best=score
            meta["bestEpoch"]=epoch
            final={k:v.detach().cpu().clone() for k,v in net.state_dict().items()}
        meta["peakBytes"]=torch.cuda.max_memory_allocated()
        (work/"retune.json").write_text(json.dumps(meta,indent=2),"utf8")
    for percent in [100,70,40,0]:
        stage=work/("train-"+str(percent))
        stage.mkdir(exist_ok=False)
        data=final if percent==100 else original if percent==0 else {
              k:torch.lerp(original[k],v,percent/100) for k,v in final.items()}
        save_file(data,str(stage/"best.safetensors"))
        spec["version"]="0.4"
        (stage/"vocab.json").write_text(json.dumps(spec,ensure_ascii=False,separators=(",",":")),"utf8")
        info={**meta,"fraction":percent,"checkpointSHA256":sha(stage/"best.safetensors")}
        (stage/"training.json").write_text(json.dumps(info,indent=2),"utf8")


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    for key in ("base","parent","work"):
        parser.add_argument(key,type=Path)
    train(**vars(parser.parse_args()))
