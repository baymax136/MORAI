"""Select the 0.5 release on prior exercises plus the public dev split only."""
import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
from compare import baseline,Editor
from select4 import development, check
from recordings import pairs
from validation import distance
from judge import letters


def tasks(v3,v4):
    rows=development(v3)
    panel=json.loads((v4/"everyday-report.json").read_text("utf8"))
    for item in panel["rows"]:
        if item["suite"]=="layout4":
            item["suite"]="layout"
        rows.append(item)
    for group,data in panel["alternatives"].items():
        for r in data["rows"]:
            rows.append(dict(input=r["input"],expected=[r["expected"]],suite="comparison",group=group))
    assert len(rows)==1368
    return rows


def vet(editor,rows,dev):
    result=check(editor,rows)
    stats=Counter()
    for raw,reference in dev:
        before=distance(letters(raw),letters(reference))
        after=distance(letters(editor.polish(raw)),letters(reference))
        stats.update(n=1,exact=int(not after),edits=after,base=before,better=int(after<before),
                     worse=int(after>before),damage=int(not before and after>0),
                     clean=int(letters(editor.polish(reference))!=letters(reference)))
    result["speech"]=stats
    result["utility"]+=3*(stats["base"]-stats["edits"])-12*stats["damage"]-2*stats["clean"]
    return result


def run(args):
    rows=tasks(args.old,args.parent)
    dev=pairs(args.work,"dev")
    out={}
    for name in args.names:
        folder=args.parent/"model" if name=="baseline" else args.work/("model-"+name)
        editor=baseline(folder) if name=="baseline" else Editor(folder)
        record=vet(editor,rows,dev)
        record["sha256"]=hashlib.sha256((folder/"morai-polish.onnx").read_bytes()).hexdigest()
        out[name]=record
        print(name,record["utility"],1368-len(record["misses"]),dict(record["speech"]),
              sum(x["damage"] for x in record["scores"].values()),flush=True)
        args.report.write_text(json.dumps(out,indent=2)+"\n","utf8")


if __name__=="__main__":
    p=argparse.ArgumentParser()
    for flag in ("old","parent","work","report"):
        p.add_argument("--"+flag,required=True,type=Path)
    p.add_argument("names",nargs="+")
    run(p.parse_args())
