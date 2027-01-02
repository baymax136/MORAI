"""Disjoint second pass, one audio clip per remaining distinct Mandarin sentence."""
import argparse
from collections import Counter
from hashlib import sha256
import json
from pathlib import Path

from compare import Editor, PACKS, benchmark, sayit
from field import examples
from judge import letters
from validation import previous, distance


def metrics(data, targets, drafts):
    out=Counter()
    for key,raw in drafts.items():
        reference=letters(targets[key])
        text=data[key]["text"]
        after=distance(letters(text),reference)
        before=distance(letters(raw),reference)
        out.update(characters=len(reference),edits=after,better=int(after<before),worse=int(after>before),
                   same=int(after==before),empty=int(not text),exact=int(after==0))
    return out


def evaluate(args):
    first=json.loads(args.report.with_name("judgement.json").read_text("utf8"))
    if first["modelSHA256"]!=sha256((args.model/"morai-polish.onnx").read_bytes()).hexdigest():
        raise RuntimeError("Changed editor")
    root=args.work/"field"
    extra=root/"remaining"
    refs={k:v for v,k in examples(root).items()}
    old=json.loads((root/"manifest.json").read_text("utf8"))
    new=json.loads((extra/"manifest.json").read_text("utf8"))
    records=json.loads((extra/"asr.json").read_text("utf8"))
    if (len(old),len(new),len(refs))!=(128,221,349) or set(refs)!={x["wav"] for x in old+new}:
        raise RuntimeError("Expected non-overlapping groups with complete coverage")
    if new!=[{k:v for k,v in row.items() if k!="text"} for row in records]:
        raise RuntimeError("Invalid ASR manifest")
    drafts={k["wav"]:k["text"] for k in records}
    if any(not x.strip() for x in drafts.values()):
        raise RuntimeError("Empty ASR output")
    out={"n":len(refs),"seconds":sum(x["samples"] for x in old+new)/16000,
         "asrSHA256":[sha256((p/"asr.json").read_bytes()).hexdigest() for p in (root,extra)],
         "modelSHA256":first["modelSHA256"],"remaining":{},"total":{}}
    args.score_empty=True
    args.repeat=1
    for name in ["asr","0.2","0.3",*PACKS]:
        if name=="asr":
            generated={k:dict(text=v) for k,v in drafts.items()}
        elif name in ("0.2","0.3"):
            editor=previous(args.baseline) if name=="0.2" else Editor(args.model)
            generated=benchmark(editor.polish,drafts,1)
        else:
            generated,_=sayit(args,name,drafts)
        tail=metrics(generated,refs,drafts)
        start=first["field"][name]
        head={**start,"exact":first["summary"]["real/all"][name]}
        full={k:x+head[k] for k,x in tail.items()}
        for k,m in [("remaining",tail),("total",full)]:
            out[k][name]={**m,"cer":round(100*m["edits"]/m["characters"],3)}
        print(name,out["total"][name],flush=True)
    args.report.write_text(json.dumps(out,indent=2)+"\n","utf8")


if __name__=="__main__":
    p=argparse.ArgumentParser()
    for key in ("work","baseline","model","sayit","bin","report"):
        p.add_argument("--"+key,required=True,type=Path)
    evaluate(p.parse_args())
