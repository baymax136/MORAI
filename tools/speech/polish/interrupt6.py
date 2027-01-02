"""Reproducible artificial speech restarts from disjoint public audio splits."""
import argparse
import hashlib
import json
from pathlib import Path
import numpy as np

# Only the latter 64 alternate recordings are used for the new challenge.
INDEX={"train":range(160),"dev":range(24),"test":range(64,128)}


def prepare(work,part):
    source=work/("pcm-"+part)
    target=work/("break-"+part)
    target.mkdir(exist_ok=True)
    base=json.loads((source/"manifest.json").read_text("utf8"))
    meta=[]
    for i,k in enumerate(INDEX[part]):
        f=base[k]
        b=(source/f"{k}.pcm").read_bytes()
        if hashlib.sha256(b).hexdigest()!=f["sha256"]:
            raise ValueError("Audio hash mismatch")
        signal=np.frombuffer(b,dtype="<i2")
        def boundary(at):
            return min(range(at-1600,at+1600,160),key=lambda n:np.mean(signal[n-128:n+128].astype(float)**2))
        start=boundary(int(len(signal)*(.21+.07*(i%4)))) if i%3 else 0
        stop=start+min((len(signal)-start)//2,15680+((i*5)%7)*3800)
        if i%2==0:
            stop=boundary(stop)
        if not (0<=start<stop-480<len(signal)-480):
            raise ValueError("Unexpected waveform length")
        # Attenuate only the partial take, perturb its speed a little.
        step=[.97,1.04,1.,1.02][i%4]
        a=signal[start:stop]
        prefix=np.interp(np.arange(0,len(a),step),np.arange(len(a)),a)*.91
        prefix[-144:]*=np.linspace(1,0,144)
        gap=[140,360,500,240,80][i%5]*16
        out=signal[:start].tobytes()+prefix.astype("<i2").tobytes()+bytes(2*gap)+signal[start:].tobytes()
        (target/f"{i}.pcm").write_bytes(out)
        meta.append(dict(i=i,index=k,wav=f["wav"],start=start,stop=stop,gap=gap,samples=len(out)//2,
                         sha256=hashlib.sha256(out).hexdigest()))
    (target/"manifest.json").write_text(json.dumps(meta,indent=2),"utf8")
    print(part,len(meta),sum(m["samples"] for m in meta)/16000,flush=True)


def load(work,part):
    from recordings import select
    folder=work/("break-"+part)
    data=json.loads((folder/"asr.json").read_text("utf8"))
    refs=select(work,part)
    if [x["wav"] for x in data]!=[list(refs)[i] for i in INDEX[part]] or (
        [{k:v for k,v in x.items() if k!="text"} for x in data]!=json.loads((folder/"manifest.json").read_text("utf8"))):
        raise ValueError("Inconsistent ASR results")
    return [(x["text"],refs[x["wav"]]) for x in data]


if __name__=="__main__":
    p=argparse.ArgumentParser()
    p.add_argument("work",type=Path)
    p.add_argument("part",choices=INDEX)
    prepare(**vars(p.parse_args()))
