"""Interpolate compatible checkpoints in parameter space; export one encoder, one decoder."""
import argparse
import json
from pathlib import Path
import torch
from safetensors.torch import load_file, save_file
from refit import sha
from export import export


def fuse(base, parent, child, out, fractions):
    meta=json.loads((child/"training.json").read_text("utf8"))
    if meta["fluency"]["inputSHA256"]!=sha(parent/"best.safetensors"):
        raise ValueError("Unrelated checkpoints")
    a,b=[json.loads((p/"vocab.json").read_text("utf8")) for p in (parent,child)]
    n=len(a["actions"])
    if (a["actions"]!=b["actions"][:n] or a["vocab"]!=b["vocab"] or a["marks"]!=b["marks"]):
        raise ValueError("Incompatible vocabularies")
    torch.set_num_threads(4)
    prior=load_file(str(parent/"best.safetensors"))
    fresh=load_file(str(child/"best.safetensors"))
    # Preserve new particle classifier rows. Align the old punctuation rows after them.
    for k in ("decode.3.weight","decode.3.bias"):
        prior[k]=torch.cat([prior[k][:n],fresh[k][n:len(b["actions"])],prior[k][n:]])
    meta["recipe"]["fuse.py"]=sha(Path(__file__),True)
    for percent in fractions:
        if not 0<percent<100:
            raise ValueError("Invalid interpolation")
        name="blend"+str(percent)
        train=out/("train-"+name)
        train.mkdir(parents=True,exist_ok=False)
        meta["blend"]=dict(percentage=percent,parent=sha(parent/"best.safetensors"),child=sha(child/"best.safetensors"))
        data={k:torch.lerp(prior[k],v,percent/100) for k,v in fresh.items()}
        save_file(data,str(train/"best.safetensors"))
        (train/"vocab.json").write_bytes((child/"vocab.json").read_bytes())
        (train/"training.json").write_text(json.dumps(meta,indent=2),"utf8")
        print(name,flush=True)
        export(base,train,out/("model-"+name))


if __name__=="__main__":
    p=argparse.ArgumentParser()
    for key in ("base","parent","child","out"):
        p.add_argument(key,type=Path)
    p.add_argument("--fractions",type=int,nargs="+",default=[25,50,75])
    fuse(**vars(p.parse_args()))
