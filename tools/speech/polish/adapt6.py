"""Continue 0.5 with partial takes and mixed-context word disambiguation."""
import argparse
from collections import defaultdict
import json
from pathlib import Path
from random import Random
import time
import torch
from torch.nn import functional as F
from safetensors.torch import load_file,save_file

from clause6 import examples
from codec import MARKS
from network import Polish
from refit import sha,assess
from train import fetch,dataset

PARENT="e85753fb43dd48812d9b789fcbf0aaee97dfb6e39d0c3753b3689b7a0f2eaeee"
VOCAB="bfcf55ad31de2070286ee5b61f867b3ec3f207374032a009f4848e771d4a025b"


def adapt(work,parent,audio):
    start=time.monotonic()
    torch.set_num_threads(3)
    fetch(work/"mt5",False,True)
    prior=parent/"MORAI-Polish-0.5.safetensors"
    vocab=parent/"model/vocab.json"
    if sha(prior)!=PARENT or sha(vocab)!=VOCAB:
        raise ValueError("Wrong 0.5 source")
    old=json.loads((parent/"model/training.json").read_text("utf8"))
    recipe=old["recipe"].copy()
    for file,expected in recipe.items():
        if Path(file).name!=file or sha(Path(__file__).with_name(file),True)!=expected:
            raise ValueError("Training source mismatch: "+file)
    for file in ("clause6.py","adapt6.py","interrupt6.py"):
        recipe[file]=sha(Path(__file__).with_name(file),True)
    if not torch.cuda.is_available() or not torch.cuda.is_bf16_supported():
        raise RuntimeError("CUDA BF16 required")
    config=json.loads(vocab.read_text("utf8"))
    valid,rows,extra=examples(work,config,audio)
    config["version"]="0.6"
    seed=extra["seed"]
    torch.manual_seed(seed)
    rng=Random(seed)
    tags={c:i for i,c in enumerate(config["actions"])}
    count=len(tags)
    missing={item[2] for row in rows+valid for item in row}-tags.keys()
    if missing:
        raise ValueError(f"Missing tags {missing}")
    train,dev=(dataset(s,config["vocab"],tags) for s in (rows,valid))
    network=Polish.restore(load_file(str(prior)),config["vocab"],count,old["actions"])
    original={k:v.clone() for k,v in network.state_dict().items()}
    if audio:
        first=work/"language-100"
        info=json.loads((first/"training.json").read_text("utf8"))
        if (info["recipe"]!=recipe or info["checkpointSHA256"]!=sha(first/"best.safetensors") or
            json.loads((first/"vocab.json").read_text("utf8"))!=config):
            raise ValueError("First stage mismatch")
        extra.update(language={k:info[k] for k in ("train","dev","bestEpoch","trace","checkpointSHA256","seed")})
        network.load_state_dict(load_file(str(first/"best.safetensors")),strict=True)
    network=network.cuda()
    network.words.requires_grad_(False)
    core,heads=[],[]
    for k,w in network.named_parameters():
        if w.requires_grad:
            (core if k.startswith(("layers.","bias","final")) else heads).append(w)
    opt=torch.optim.AdamW([dict(params=core,lr=3.5e-6 if audio else 7e-6),
                           dict(params=heads,lr=5e-5 if audio else .000145)],weight_decay=.005,fused=True)
    weight=torch.tensor([1.,1.15]+[2.35]*(old["actions"]-2)+[3.6]*(count-old["actions"]),device="cuda")
    widths=defaultdict(list)
    for i,row in enumerate(rows):
        widths[16*((len(row)+15)//16)].append(i)
    batch,epochs=80,2 if audio else 4
    stage="speech" if audio else "language"
    meta=dict(release="0.6",stage=stage,extra=extra,base=old["base"],parent="MORAI-Polish-0.5",
              device=torch.cuda.get_device_name(),torch=torch.__version__,parentSHA256=PARENT,seed=seed,
              train=len(rows),dev=len(valid),batch=batch,epochs=epochs,actions=count,retainedActions=old["actions"],
              weights=sum(p.numel() for p in network.parameters()),
              tuned=sum(p.numel() for p in network.parameters() if p.requires_grad),recipe=recipe,trace=[])
    print(meta["device"],stage,len(rows),len(valid),extra["aligned"],flush=True)
    high=-1e9
    for epoch in range(epochs+1):
        if epoch:
            network.train()
            steps=[]
            for width,indices in widths.items():
                rng.shuffle(indices)
                steps.extend((width,indices[i:i+batch]) for i in range(0,len(indices),batch))
            rng.shuffle(steps)
            for width,items in steps:
                ids,marks,target,ends=train[items,:,:width].unbind(1)
                opt.zero_grad(set_to_none=True)
                with torch.autocast("cuda",dtype=torch.bfloat16):
                    a,b=network(ids,marks).split([count,len(MARKS)],-1)
                    loss=F.cross_entropy(a.flatten(0,1),target.flatten(),weight)
                    loss+=.32*F.cross_entropy(b.flatten(0,1),ends.flatten())
                loss.backward()
                torch.nn.utils.clip_grad_norm_(network.parameters(),1.,error_if_nonfinite=True)
                opt.step()
        row=assess(network,dev,count,batch)
        score=.4*row["editF1"]+.34*row["fixExact"]+.26*row["cleanExact"]-5*row["copyError"]
        row.update(epoch=epoch,score=score,seconds=round(time.monotonic()-start,2))
        meta["trace"].append(row)
        print(epoch,score,row,flush=True)
        if epoch and score>high:
            high=score
            meta["bestEpoch"]=epoch
            final={k:v.detach().cpu().clone() for k,v in network.state_dict().items()}
        meta["peakBytes"]=torch.cuda.max_memory_allocated()
        (work/(stage+".json")).write_text(json.dumps(meta,indent=2),"utf8")
    for ratio in ([100,65,35] if audio else [100]):
        folder=work/(stage+"-"+str(ratio))
        folder.mkdir(exist_ok=False)
        state=final if ratio==100 else {k:torch.lerp(original[k],v,ratio/100) for k,v in final.items()}
        if ratio!=100:
            for k in ("decode.3.weight","decode.3.bias"):
                state[k][old["actions"]:count]=final[k][old["actions"]:count]
        save_file(state,str(folder/"best.safetensors"))
        (folder/"vocab.json").write_text(json.dumps(config,ensure_ascii=False,separators=(",",":")),"utf8")
        (folder/"training.json").write_text(json.dumps(dict(**meta,fraction=ratio,
            checkpointSHA256=sha(folder/"best.safetensors")),indent=2),"utf8")


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("work",type=Path)
    parser.add_argument("parent",type=Path)
    parser.add_argument("--audio",action="store_true")
    adapt(**vars(parser.parse_args()))
