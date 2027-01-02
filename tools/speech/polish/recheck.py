"""Rescore just the new editor policy with the same model and same external outputs."""
from collections import Counter
from hashlib import sha256
import argparse
import json
from pathlib import Path
from statistics import median

from compare import Editor,benchmark
from challenge import compact
from contrast import key
from expanded import metrics
from field import examples
from judge import layout,letters,suites
from validation import distance


def read(p):
    return json.loads(p.read_text("utf8"))


def update(data,editor,prior,model_hash):
    rows=data["rows"]
    if data["modelSHA256"]!=model_hash:
        raise ValueError("The policy comparison requires identical weights")
    scores=benchmark(editor.polish,{r["id"]:r["input"] for r in rows},1)
    for row in rows:
        norm=compact if row["group"]=="old" else key
        values=row["output"]
        values["original"]=values["0.3"]
        values["0.3"]=scores[row["id"]]["text"]
        row["exact"]["original"]=row["exact"]["0.3"]
        row["exact"]["0.3"]=norm(values["0.3"]) in [norm(e) for e in row["expected"]]
    for name,result in data["summary"].items():
        suite,group=name.split("/",1)
        if suite=="real":
            continue
        group_rows=[r for r in rows if r["suite"]==suite and (group=="all" or group==r["group"])]
        if result["n"]!=len(group_rows):
            raise ValueError("Group mismatch")
        result["original"]=result["0.3"]
        n=sum(r["exact"]["0.3"] for r in group_rows)
        if prior:
            result["0.3"]=n
        else:
            norm=lambda r:key(r["expected"][0])
            edits=sum(distance(norm(r),key(r["output"]["0.3"])) for r in group_rows)
            result["0.3"]=dict(exact=n,cer=round(100*edits/sum(len(norm(r)) for r in group_rows),3))
    data["policy"]={"version":"0.3.1","writingSHA256":sha256(Path(__file__).with_name("writing.py").read_bytes()).hexdigest(),
                    "runtimeSHA256":sha256(Path(__file__).with_name("polish.py").read_bytes()).hexdigest()}
    return [s["ms"] for s in scores.values()]


def run(args):
    first=args.reports/"first"
    data=read(first/"judgement.json")
    old_field=read(first/"field.json")
    dictionary=read(first/"dictation.json")
    model=Editor(args.model)
    digest=sha256((args.model/"morai-polish.onnx").read_bytes()).hexdigest()
    if data["modelSHA256"]!=digest or old_field["modelSHA256"]!=digest:
        raise ValueError("Unexpected graph")
    cases,clean,duration=suites(args)
    before=[{k:r[k] for k in ("id","input","expected","suite","group")} for r in data["rows"]]
    if before!=[r for r in cases if r["suite"]!="real"] or data["fieldSeconds"]!=round(duration,2):
        raise ValueError("Inputs changed")
    timing=update(data,model,True,digest)
    update(dictionary,model,False,digest)
    layout_stats=Counter()
    for row in data["rows"]:
        if row["suite"]=="layout":
            layout_stats.update(layout(row["expected"][0],row["output"]["0.3"]))
    data["layout"]["original"]=data["layout"]["0.3"]
    data["layout"]["0.3"]={**layout_stats,"f1":round(2*layout_stats["hit"]/max(1,layout_stats["wanted"]+layout_stats["placed"]),4)}
    data["clean"]["original"]=data["clean"]["0.3"]
    data["clean"]["0.3"]=dict(n=len(clean),changed=sum(letters(model.polish(t))!=letters(t) for t in clean))
    field=args.work/"field"
    refs={k:v for v,k in examples(field).items()}
    full=Counter()
    for i,(p,label) in enumerate([(field,"first"),(field/"remaining","remaining")]):
        f=p/"asr.json"
        if sha256(f.read_bytes()).hexdigest()!=old_field["asrSHA256"][i]:
            raise ValueError("Changed field data")
        drafts={x["wav"]:x["text"] for x in read(f)}
        res=benchmark(model.polish,drafts,1)
        subset=metrics(res,refs,drafts)
        full.update(subset)
        s={**subset,"cer":round(100*subset["edits"]/subset["characters"],3)}
        if label=="first":
            timing.extend(v["ms"] for v in res.values())
            data["field"]["original"]=data["field"]["0.3"]
            data["field"]["0.3"]={k:v for k,v in s.items() if k!="exact"}
            for group in ("real/all","real/FLEURS"):
                group=data["summary"][group]
                group["original"]=group["0.3"]
                group["0.3"]=s["exact"]
        else:
            old_field[label]["original"]=old_field[label]["0.3"]
            old_field[label]["0.3"]=s
    old_field["policy"]=data["policy"]
    old_field["total"]["original"]=old_field["total"]["0.3"]
    old_field["total"]["0.3"]={**full,"cer":round(100*full["edits"]/full["characters"],3)}
    assert len(timing)==590
    data["medianMs"]["original"]=data["medianMs"]["0.3"]
    data["medianMs"]["0.3"]=round(median(timing),2)
    for name,row in [("judgement",data),("dictation",dictionary),("field",old_field)]:
        (args.reports/(name+".json")).write_text(json.dumps(row,indent=2,ensure_ascii=False)+"\n","utf8")
    print(data["summary"]["new/all"],data["clean"],old_field["total"]["0.3"],flush=True)


if __name__=="__main__":
    p=argparse.ArgumentParser()
    for field in ("work","baseline","model","reports"):
        p.add_argument("--"+field,type=Path,required=True)
    run(p.parse_args())
