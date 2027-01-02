"""Calibrate how much of the speech pass to retain before INT8 export."""
import argparse
import json
from pathlib import Path
from safetensors.torch import load_file,save_file
import torch
from refit import sha


def mix(work,fraction):
    torch.set_num_threads(4)
    run=work/"speech-100"
    meta=json.loads((run/"training.json").read_text("utf8"))
    start=work/"repeat-50"/"best.safetensors"
    stop=run/"best.safetensors"
    if (sha(start)!=meta["extra"]["restartSHA256"] or sha(stop)!=meta["checkpointSHA256"]
            or meta["fraction"]!=100 or not 0<fraction<100):
        raise ValueError("Unexpected mixture sources")
    lo,hi=meta["retainedActions"],meta["actions"]
    initial,trained=load_file(str(start)),load_file(str(stop))
    merged={}
    for k,v in trained.items():
        w=initial[k]
        if k in ("decode.3.weight","decode.3.bias"):
            w=torch.cat([w[:lo],v[lo:hi],w[lo:]])
        merged[k]=torch.lerp(w,v,fraction/100)
    folder=work/f"speech-{fraction}"
    folder.mkdir(exist_ok=False)
    save_file(merged,str(folder/"best.safetensors"))
    meta.update(fraction=fraction,checkpointSHA256=sha(folder/"best.safetensors"),
                mixtureCode=sha(Path(__file__),True))
    (folder/"vocab.json").write_bytes((run/"vocab.json").read_bytes())
    (folder/"training.json").write_text(json.dumps(meta,indent=2),"utf8")


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("work",type=Path)
    parser.add_argument("fraction",type=int,choices=range(1,100),metavar="PERCENT")
    mix(**vars(parser.parse_args()))
