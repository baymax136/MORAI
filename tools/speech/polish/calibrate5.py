"""Fit only new rows on frozen 0.5 representations. No teacher or extra inference graph."""
import argparse
import json
from pathlib import Path
import torch
from torch.nn import functional as F
from safetensors.torch import load_file,save_file
from codec import BLANK
from heard import SEED,augmented
from network import Polish
from recordings import pairs
from refit import sha
from train import dataset


def train(work):
    src=work/"speech-8"
    torch.manual_seed(SEED)
    torch.set_num_threads(4)
    spec=json.loads((src/"vocab.json").read_text("utf8"))
    meta=json.loads((src/"training.json").read_text("utf8"))
    if sha(src/"best.safetensors")!=meta["checkpointSHA256"]:
        raise ValueError("Stale calibration input")
    total=len(spec["actions"])
    first=meta["retainedActions"]
    net=Polish.restore(load_file(str(src/"best.safetensors")),spec["vocab"],total).cuda().eval()
    net.requires_grad_(False)
    tags={x:i for i,x in enumerate(spec["actions"])}
    # Reuse only a prefix of the same training generator. No acceptance items.
    audio=pairs(work,"train")
    bank={}
    for row in augmented(work/"mt5/train.tsv",audio,spec["spokenLexicon"],set(),SEED,24600,False):
        bank.setdefault(tuple(t[0] for t in row),row)
        if len(bank)>=23000:
            break
    # Only output rows newly introduced by the second pass can be updated.
    vectors=[]
    captions=[]
    def capture(module,inputs):
        vectors.append(inputs[0].detach().float())
    hook=net.decode[-1].register_forward_pre_hook(capture)
    samples=sorted(bank.values(),key=len)
    x=dataset(samples,spec["vocab"],tags)
    with torch.no_grad():
        for batch,items in zip(x.split(96),range(0,len(samples),96)):
            w=len(samples[min(len(samples),items+96)-1])
            net(batch[:,0,:w],batch[:,1,:w])
            valid=batch[:,2,:w]>=0
            vectors[-1]=vectors[-1][valid]
            captions.append(batch[:,2,:w][valid])
    hook.remove()
    x=torch.cat(vectors)
    y=torch.cat(captions)
    pos=(y>=first).nonzero().flatten()
    neg=(y<first).nonzero().flatten()
    last=net.decode[-1]
    w=last.weight[first:total].clone().requires_grad_()
    b=last.bias[first:total].clone().requires_grad_()
    opt=torch.optim.AdamW([w,b],lr=.0025,weight_decay=.005)
    print("positive",pos.numel(),"protected",neg.numel(),flush=True)
    for _ in range(6):
        for ids in pos[torch.randperm(pos.numel(),device="cuda")].split(192):
            ix=torch.cat([ids,neg[torch.randint(neg.numel(),(len(ids)*5,),device="cuda")]])
            logits=torch.cat([last(x[ix])[:,:first],F.linear(x[ix],w,b)],-1)
            loss=F.cross_entropy(logits,y[ix])
            opt.zero_grad(set_to_none=True)
            loss.backward()
            opt.step()
    if not torch.isfinite(w).all() or not torch.isfinite(b).all():
        raise ValueError("Invalid calibration")
    state=net.cpu().state_dict()
    state["decode.3.weight"][first:total]=w.detach().cpu()
    state["decode.3.bias"][first:total]=b.detach().cpu()
    target=work/"speech-cal"
    target.mkdir(exist_ok=False)
    save_file(state,str(target/"best.safetensors"))
    meta["calibration"]=dict(input=meta["checkpointSHA256"],code=sha(Path(__file__),True),
               rows=total-first,tokens=pos.numel(),negativePool=neg.numel(),passes=6)
    meta["checkpointSHA256"]=sha(target/"best.safetensors")
    (target/"vocab.json").write_bytes((src/"vocab.json").read_bytes())
    (target/"training.json").write_text(json.dumps(meta,indent=2),"utf8")


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("work",type=Path)
    train(parser.parse_args().work)
