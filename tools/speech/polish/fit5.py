"""Continuation in two passes. Do not pass any acceptance recordings to train()."""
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
from restarts import generate

SEED=208167
COUNT=30500
PARENT="4ec15dde287c96855904447978baa08e5202052e9d0d97e02bac66fad79cba79"
VOCAB="5843ff83d845b8277fc3a616c19676f0094c267426b9dc3f7a2c4c12d8698d7e"


def train(base,parent,work,speech=False,epochs=4,batch=80):
    fetch(base,False,True)
    start=time.monotonic()
    ptr=parent/"MORAI-Polish-0.4.safetensors"
    vocab=parent/"model/vocab.json"
    if sha(ptr)!=PARENT or sha(vocab)!=VOCAB:
        raise ValueError("Expected original 0.4 files")
    spec=json.loads(vocab.read_text("utf8"))
    prior=json.loads((parent/"model/training.json").read_text("utf8"))
    recipe=dict(prior["recipe"])
    for name,digest in recipe.items():
        if Path(name).name!=name or sha(Path(__file__).with_name(name),True)!=digest:
            raise ValueError("Training dependency changed: "+name)
    for name in ("restarts.py","fit5.py"):
        recipe[name]=sha(Path(__file__).with_name(name),True)
    if not torch.cuda.is_available() or not torch.cuda.is_bf16_supported():
        raise ValueError("CUDA BF16 support required")
    torch.manual_seed(SEED)
    torch.set_num_threads(4)
    rng=Random(SEED)
    seen=set()
    extra={}
    filename="repeat"
    startfile=ptr
    if speech:
        from heard import examples
        filename="speech"
        startfile=work/"repeat-50"/"best.safetensors"
        earlier=json.loads((startfile.parent/"training.json").read_text("utf8"))
        if earlier["checkpointSHA256"]!=sha(startfile) or recipe!=earlier["recipe"]:
            raise ValueError("Mismatched restart pass")
        for name in ("recordings.py","heard.py"):
            recipe[name]=sha(Path(__file__).with_name(name),True)
        epochs=3
        validation,rows,extra=examples(work,spec,seen)
        extra.update(restartPass=earlier["trace"],restartMix=earlier["fraction"],restartSHA256=sha(startfile))
    else:
        validation=list(distinct_rows(generate(base/"dev.tsv",SEED+1,2200,True),seen))
        rows=list(distinct_rows(generate(base/"train.tsv",SEED,COUNT),seen))
    tags={x:i for i,x in enumerate(spec["actions"])}
    if {item[2] for row in rows for item in row}-set(tags):
        raise ValueError("Unexpected edit classes")
    trainset,dev=(dataset(s,spec["vocab"],tags) for s in (rows,validation))
    state=load_file(str(startfile))
    prior_count=prior["actions"]
    net=Polish.restore(state,spec["vocab"],len(tags),prior_count).cuda()
    original={k:v.detach().cpu().clone() for k,v in net.state_dict().items()}
    net.words.requires_grad_(False)
    core=[]
    heads=[]
    for name,p in net.named_parameters():
        if p.requires_grad:
            (core if name.startswith(("layers.","bias","final")) else heads).append(p)
    optimizer=torch.optim.AdamW([dict(params=core,lr=5e-6 if speech else 7e-6),dict(params=heads,lr=.00015 if speech else .00011)],fused=True,weight_decay=.005)
    weights=torch.tensor([1.,1.3]+[2.65]*(prior_count-2)+[4.0]*(len(tags)-prior_count),device="cuda")
    buckets={}
    for i,row in enumerate(rows):
        buckets.setdefault(math.ceil(len(row)/16)*16,[]).append(i)
    meta=dict(release="0.5",stage=filename,extra=extra,base=prior["base"],parent="MORAI-Polish-0.4",parentSHA256=PARENT,
              device=torch.cuda.get_device_name(),torch=torch.__version__,train=len(rows),dev=len(validation),
              seed=SEED,batch=batch,epochs=epochs,actions=len(tags),retainedActions=prior_count,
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
        if epoch and score>best:
            best=score
            meta["bestEpoch"]=epoch
            final={k:v.detach().cpu().clone() for k,v in net.state_dict().items()}
        meta["peakBytes"]=torch.cuda.max_memory_allocated()
        (work/(filename+".json")).write_text(json.dumps(meta,indent=2),"utf8")
    for percent in ([100,65,35] if speech else [50,100]):
        stage=work/(filename+"-"+str(percent))
        stage.mkdir(exist_ok=False)
        data=final if percent==100 else original if percent==0 else {
              k:torch.lerp(original[k],v,percent/100) for k,v in final.items()}
        if speech:
            for name in ("decode.3.weight","decode.3.bias"):
                data[name][prior_count:len(tags)]=final[name][prior_count:len(tags)]
        save_file(data,str(stage/"best.safetensors"))
        spec["version"]="0.5"
        (stage/"vocab.json").write_text(json.dumps(spec,ensure_ascii=False,separators=(",",":")),"utf8")
        info={**meta,"fraction":percent,"checkpointSHA256":sha(stage/"best.safetensors")}
        (stage/"training.json").write_text(json.dumps(info,indent=2),"utf8")


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    for key in ("base","parent","work"):
        parser.add_argument(key,type=Path)
    parser.add_argument("--speech",action="store_true")
    train(**vars(parser.parse_args()))
