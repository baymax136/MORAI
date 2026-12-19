"""Continue from a verified 0.2 checkpoint and choose candidates without the release tests."""
import argparse
import hashlib
import json
import math
from pathlib import Path
import random
import time

import torch
from torch.nn import functional as F
from safetensors.torch import load_file, save_file

from codec import MARKS
from network import LIMIT, Polish
from practice import generate
from train import dataset, distinct_rows, fetch

HERE = Path(__file__).resolve().parent
PARENT = "51022647ab19ece2133a75a26d99575c96a47c158ef0612b6b37fb7e122e35a1"
VOCAB = "8d5db22538c01018300e86b5f0c6927416ed2cc4989b658aa0015bf49a8fb454"
RECIPES = ("codec.py","train.py","network.py","corpus.py","focus.py","balance.py","practice.py","refit.py")


def sha(path, source=False):
    data = path.read_bytes()
    return hashlib.sha256(data.replace(b"\r\n", b"\n") if source else data).hexdigest()


def assess(net, valid, n, batch):
    net.eval()
    with torch.inference_mode(), torch.autocast("cuda", dtype=torch.bfloat16):
        guesses = []
        for b in valid.split(batch):
            x,m = net(b[:,0],b[:,1]).split([n,len(MARKS)], -1)
            guesses.append(torch.stack([x.argmax(-1),m.argmax(-1)], dim=1))
        pred, mark = torch.cat(guesses).unbind(1)
        truth, expected = valid[:,2],valid[:,3]
        def f1(a,b):
            return (2*((a==b)&(b>0)).sum() / ((b>0).sum()+((a>0)&(b>=0)).sum()).clamp_min(1)).item()
        false = (((truth == 0)&(pred!=0)).sum()/(truth==0).sum()).item()
        changed = ((truth>0).any(-1))
        match = ((pred==truth)|(truth<0)).all(-1)
        return dict(editF1=f1(pred,truth), markF1=f1(mark,expected),
                    copyError=false, cleanExact=match[~changed].float().mean().item(),
                    fixExact=match[changed].float().mean().item())


def train(base, parent, dest, seed, count, epochs, batch, preset):
    t0=time.monotonic()
    fetch(base, False, True)
    if not torch.cuda.is_available() or not torch.cuda.is_bf16_supported():
        raise RuntimeError("A GPU with CUDA BF16 support is required")
    ptr=parent/"MORAI-Polish-0.2.safetensors"
    lex=parent/"model/vocab.json"
    if sha(ptr)!=PARENT or sha(lex)!=VOCAB:
        raise ValueError("Unexpected parent")
    dest.mkdir(exist_ok=False,parents=True)
    rng=random.Random(seed)
    torch.manual_seed(seed)
    torch.set_num_threads(4)
    old=json.loads(lex.read_text("utf8"))
    vocab,prev=old["vocab"],old["actions"]
    # Reserve a fixed shared development fold before building either training set.
    seen=set()
    val=list(distinct_rows(generate(base/"dev.tsv",74191,3800,True),seen))
    rows=list(distinct_rows(generate(base/"train.tsv",seed,count),seen))
    actions=prev+sorted({t[2] for row in rows for t in row}-set(prev))
    tags={a:i for i,a in enumerate(actions)}
    n=len(tags)
    if any(x[2] not in tags for row in val for x in row):
        raise ValueError("Development target outside the new action set")
    spec={k:old[k] for k in ["format","marks","vocab","limit"]}
    spec.update(actions=actions,version="0.3")
    (dest/"vocab.json").write_text(json.dumps(spec,ensure_ascii=False,separators=(",",":")),"utf8")
    training, valid=dataset(rows,vocab,tags),dataset(val,vocab,tags)
    net=Polish.restore(load_file(str(ptr)),vocab,n,len(prev)).cuda()
    net.words.requires_grad_(False)
    # Preserve the original 136 action rows, including the learned stop/copy bias.
    backbone=[p for name,p in net.named_parameters() if name.startswith(("layers.","bias","final"))]
    decoder=[p for name,p in net.named_parameters() if name.startswith(("decode.","observed.","local.","context.","boundary."))]
    assert len(backbone+decoder)==sum(p.requires_grad for p in net.parameters())
    rates,loss_weights,pm={
        "balanced":((1.6e-5,.00037),(1.,1.45,3.8),.39),
        "precision":((9e-6,.00029),(1.45,1.35,2.8),.5),
        "coverage":((2.2e-5,.00046),(1.,1.75,5.),.28)
    }[preset]
    opt=torch.optim.AdamW([{"params":backbone},{"params":decoder}],fused=True,betas=(.9,.98),weight_decay=.005)
    weights=torch.tensor([*loss_weights[:2]]+[loss_weights[2]]*(n-2),device="cuda")
    punct=torch.tensor([1.,2.,2.,3.,3.,3.,3.,3.,4.,4.,4.],device="cuda")
    by_length={}
    for i,row in enumerate(rows):
        by_length.setdefault(math.ceil(len(row)/16)*16,[]).append(i)
    meta=dict(release="0.3", base="google/mt5-small@73fb5dbe4756edadc8fbe8c769b0a109493acf7a",
              parent="MORAI-Polish-0.2", parentSHA256=PARENT, retainedActions=len(prev), actions=n,
              weights=sum(p.numel() for p in net.parameters()),tuned=sum(p.numel() for p in net.parameters() if p.requires_grad),
              train=len(training), dev=len(valid), requested=count,seed=seed,epochs=epochs,batch=batch,preset=preset,
              device=torch.cuda.get_device_name(), torch=torch.__version__,
              recipe={p:sha(HERE/p,True) for p in RECIPES},trace=[])
    print(meta["device"],preset,"train",len(rows),"dev",len(val),"actions",n,"weights",meta["weights"],flush=True)
    total=epochs*sum(math.ceil(len(group)/batch) for group in by_length.values())
    step=0
    best=-1e6
    for epoch in range(1,epochs+1):
        net.train()
        schedule=[]
        for k,group in by_length.items():
            rng.shuffle(group)
            schedule.extend((k,group[i:i+batch]) for i in range(0,len(group),batch))
        rng.shuffle(schedule)
        for width,idx in schedule:
            step+=1
            opt.zero_grad(set_to_none=True)
            lr=min(1.,step/100)*(.12+.88*math.cos(step*math.pi/(2*total)))
            for group,rate in zip(opt.param_groups,rates):
                group["lr"]=rate*lr
            x,obs,target,bound=training[idx,:,:width].unbind(1)
            with torch.autocast("cuda",dtype=torch.bfloat16):
                a,b=net(x,obs).split([n,len(MARKS)],-1)
                loss=F.cross_entropy(a.flatten(0,1),target.flatten(),weights)+pm*F.cross_entropy(b.flatten(0,1),bound.flatten(),punct)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(net.parameters(),1.,error_if_nonfinite=True)
            opt.step()
            if step==1 or step%400==0:
                print(step,total,round(loss.item(),4),round(time.monotonic()-t0,1),flush=True)
        result=assess(net,valid,n,batch)
        score=(.4*result["editF1"]+.25*result["fixExact"]+.25*result["cleanExact"]+
               .10*result["markF1"]-4*result["copyError"])
        result.update(epoch=epoch,score=score,step=step,seconds=round(time.monotonic()-t0,2))
        print(json.dumps(result),flush=True)
        meta["trace"].append(result)
        if score>best:
            best=score
            meta["bestEpoch"]=epoch
            save_file({k:v.contiguous() for k,v in net.state_dict().items()},str(dest/"best.safetensors"))
        meta["peakBytes"]=torch.cuda.max_memory_allocated()
        (dest/"training.json").write_text(json.dumps(meta,indent=2),"utf8")


if __name__=="__main__":
    p=argparse.ArgumentParser()
    for field in ("base","parent","dest"):
        p.add_argument(field,type=Path)
    for key,num in dict(epochs=5,count=64000,seed=81577,batch=96).items():
        p.add_argument("--"+key,type=int,default=num)
    p.add_argument("--preset",choices=["balanced","precision","coverage"],default="balanced")
    train(**vars(p.parse_args()))
