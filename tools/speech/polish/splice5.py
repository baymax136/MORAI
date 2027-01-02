"""Post-freeze stress panel. The restart is simulated, the waveform is human.

Build audio without using ASR text or reference labels. Score every example,
including partial syllables, repeated names and restarts suppressed by ASR.
"""
import argparse
from hashlib import sha256
import json
from pathlib import Path

import numpy as np


def prepare(work):
    src=work/"pcm-test"
    dest=work/"splice"
    dest.mkdir(exist_ok=True)
    rows=json.loads((src/"manifest.json").read_text("utf8"))
    if len(rows)!=128:
        raise ValueError("Missing source audio")
    data=[]
    for idx,row in enumerate(rows[:64]):
        pcm=(src/f"{idx}.pcm").read_bytes()
        if sha256(pcm).hexdigest()!=row["sha256"]:
            raise ValueError("Unexpected waveform")
        audio=np.frombuffer(pcm,dtype="<i2")
        # Use a quiet 20 ms interval near the selected cut. Only adjust the
        # first partial take. The second take contains the entire recording.
        center=min(len(audio)//2,16000+idx%4*6400)
        cut=min(range(center-2400,center+2400,160),
                key=lambda i:np.square(audio[i-160:i+160].astype(float)).mean())
        if cut<480 or cut>=len(audio):
            raise ValueError("Short waveform")
        prefix=audio[:cut].copy()
        prefix[-160:]=(prefix[-160:]*np.linspace(1,0,160)).astype("<i2")
        gap=1600 if (idx//4)%2==0 else 6400
        output=prefix.tobytes()+bytes(2*gap)+pcm
        (dest/f"{idx}.pcm").write_bytes(output)
        data.append(dict(i=idx,wav=row["wav"],cut=cut,gap=gap,samples=len(output)//2,
                         sha256=sha256(output).hexdigest()))
    (dest/"manifest.json").write_text(json.dumps(data,indent=2),"utf8")


def evaluate(args):
    from bench5 import metrics
    from compare import Editor,baseline,benchmark,sayit
    from judge import letters
    from recordings import pairs
    dest=args.work/"splice"
    rows=json.loads((dest/"asr.json").read_text("utf8"))
    manifest=json.loads((dest/"manifest.json").read_text("utf8"))
    if len(rows)!=64 or [{k:v for k,v in r.items() if k!="text"} for r in rows]!=manifest:
        raise ValueError("ASR manifest mismatch")
    drafts={str(i):r["text"] for i,r in enumerate(rows)}
    args.repeat=1
    args.score_empty=True
    results={"asr":{k:dict(text=t) for k,t in drafts.items()}}
    results["0.4"]=benchmark(baseline(args.baseline).polish,drafts,1)
    results["0.5"]=benchmark(Editor(args.model).polish,drafts,1)
    results["4B"],worker=sayit(args,"4B",drafts)
    originals=pairs(args.work,"test")
    base=json.loads((args.work/"pcm-test"/"manifest.json").read_text("utf8"))
    if any(r["wav"]!=src["wav"] for r,src in zip(rows,base)):
        raise ValueError("ASR order mismatch")
    panel=[dict(input=x,expected=originals[int(i)][1],clean=originals[int(i)][0],
                output={k:v[i]["text"] for k,v in results.items()}) for i,x in drafts.items()]
    summary={k:metrics(panel,k,letters) for k in results}
    for r in panel:
        r["output"]["original"]=r["clean"]
    data=dict(metrics=summary,original=metrics(panel,"original",letters),worker=worker,
              model=sha256((args.model/"morai-polish.onnx").read_bytes()).hexdigest(),
              seconds=sum(r["samples"] for r in rows)/16000,
              inputs=sha256((dest/"asr.json").read_bytes()).hexdigest())
    args.report.write_text(json.dumps(data,indent=2),"utf8")
    print({n:(x["cer"],x["exact"]) for n,x in summary.items()})


if __name__=="__main__":
    p=argparse.ArgumentParser()
    p.add_argument("--prepare",action="store_true")
    p.add_argument("--work",required=True,type=Path)
    for k in ["model","baseline","bin","sayit","report"]:
        p.add_argument("--"+k,type=Path)
    opts=p.parse_args()
    if opts.prepare:
        prepare(opts.work)
    else:
        evaluate(opts)
