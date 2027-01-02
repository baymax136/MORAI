"""Evaluate the 0.3 and 0.4 CPU editors on identical public ASR outputs."""
import argparse
from collections import Counter
from hashlib import sha256
import json
from pathlib import Path

from compare import Editor,baseline
from field import examples
from judge import letters
from validation import distance


def load(folder):
    root=folder/"field"
    records=[]
    hashes=[]
    for p in (root,root/"remaining"):
        data=(p/"asr.json").read_bytes()
        hashes.append(sha256(data).hexdigest())
        items=json.loads(data)
        if [{k:v for k,v in r.items() if k!="text"} for r in items]!=json.loads((p/"manifest.json").read_text("utf8")):
            raise ValueError("Public audio manifest mismatch")
        if not all(row["text"].strip() for row in items):
            raise ValueError("Empty ASR input")
        records+=items
    refs={k:v for v,k in examples(root).items()}
    if len(refs)!=349 or len(records)!=349 or {r["wav"] for r in records}!=set(refs):
        raise ValueError("Incomplete Mandarin test split")
    return records,refs,hashes


def run(args):
    records,refs,hashes=load(args.work)
    parent=json.loads((args.baseline.parent/"field.json").read_text("utf8"))
    report=dict(n=len(records),asrSHA256=hashes,sameASR=parent["asrSHA256"]==hashes,
        seconds=sum(r["samples"] for r in records)/16000,metrics={},clean={},
        sha256=sha256((args.model/"morai-polish.onnx").read_bytes()).hexdigest())
    for name,edit in [("asr",lambda x:x),("0.3",baseline(args.baseline).polish),("0.4",Editor(args.model).polish)]:
        counts=Counter()
        for row in records:
            ref=letters(refs[row["wav"]])
            x=row["text"]
            before=distance(letters(x),ref)
            result=letters(edit(x))
            err=distance(result,ref)
            counts.update(edits=err,characters=len(ref),exact=int(err==0),better=int(err<before),
                worse=int(err>before),same=int(err==before),changed=int(letters(x)!=result))
        report["metrics"][name]={**counts,"cer":round(100*counts["edits"]/counts["characters"],3)}
        if name!="asr":
            report["clean"][name]=sum(letters(edit(t))!=letters(t) for t in refs.values())
        print(name,report["metrics"][name],flush=True)
    args.report.write_text(json.dumps(report,indent=2)+"\n","utf8")


if __name__=="__main__":
    p=argparse.ArgumentParser()
    for name in ("work","baseline","model","report"):
        p.add_argument("--"+name,type=Path,required=True)
    run(p.parse_args())
