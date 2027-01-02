"""Paired end-to-end challenges. Keep FLEURS and user speech off the HTML page."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
from statistics import median
from bench5 import metrics,DRAFTS
from compare import baseline,Editor,benchmark,sayit
from contrast import key
from field4 import load
from interrupt6 import load as interrupted
from judge import letters,frozen
from quantities import typeset
from recordings import pairs

CASES="04c5cec8feb63b27dab6f3c0eeece514ed64472f92e1b86971341c942e1e50a0"
SUITES=("text","voice","field","alternate","splice","break")
COUNTS=dict(zip(SUITES,[80,160,349,128,64,64]))


def panel(work,name):
    def row(x,y,group="field",**extra):
        return dict(input=x,expected=y,group=group,suite=name,**extra)
    if name in ("text","voice"):
        items=[(g,v[0],v[-1]) for g,lines in frozen("spoken6.json",CASES).items() for v in lines]
        if name=="text":
            data=[row(x,y,g) for g,x,y in items]
        else:
            data=[]
            for i,clip in enumerate(json.loads((work/"voice6.json").read_text("utf8"))):
                if ((clip["group"],clip["text"],clip["target"])!=items[i%80] or
                    (clip["speakerId"],clip["speed"])!=[(6,1.08),(60,1.13)][i//80]):
                    raise ValueError("Unexpected voice")
                data.append(row(clip["draft"],clip["target"],clip["group"],voice=clip["speakerId"],
                                audioHash=clip["sha256"],samples=clip["samples"]))
    elif name=="field":
        records,refs,hashes=load(work)
        if hashes!=DRAFTS:
            raise ValueError("Historical field set mismatch")
        data=[row(r["text"],refs[r["wav"]],samples=r["samples"]) for r in records]
    elif name=="alternate":
        data=[row(x,y) for x,y in pairs(work,"test")]
    elif name=="splice":
        folder=work/"splice"
        records=json.loads((folder/"asr.json").read_text("utf8"))
        if [{k:v for k,v in r.items() if k!="text"} for r in records]!=json.loads((folder/"manifest.json").read_text("utf8")):
            raise ValueError("Unexpected splice")
        data=[row(r["text"],ref) for r,(_,ref) in zip(records,pairs(work,"test"))]
    elif name=="break":
        data=[row(x,y) for x,y in interrupted(work,"test")]
    if len(data)!=COUNTS[name] or any(not r["input"].strip() for r in data):
        raise ValueError("Bad suite "+name)
    return data


def get(args,name):
    rows=panel(args.work,name)
    drafts={str(i):r["input"] for i,r in enumerate(rows)}
    digest=sha256(json.dumps(drafts,sort_keys=True).encode()).hexdigest()
    path=args.work/("control-"+name+".json")
    if args.collect:
        args.repeat=1
        args.score_empty=True
        data,stats=sayit(args,"4B",drafts)
        path.write_text(json.dumps(dict(sha=digest,worker=stats,data=data)),"utf8")
        print(name,len(rows),stats,flush=True)
        return
    cache=json.loads(path.read_text("utf8"))
    if cache["sha"]!=digest or set(drafts)!=set(cache["data"]):
        raise ValueError("Different worker inputs")
    return rows,drafts,cache


def run(args):
    if args.collect:
        for name in args.collect:
            get(args,name)
        return
    prev=baseline(args.baseline)
    model=Editor(args.model)
    report=dict(model=sha256((args.model/"morai-polish.onnx").read_bytes()).hexdigest(),test=CASES,
                summary={},rows=[],worker={},inputs={},timing={},seconds={})
    for name in SUITES:
        rows,drafts,cache=get(args,name)
        report["worker"][name]=cache["worker"]
        report["inputs"][name]=cache["sha"]
        result={"asr":{k:dict(text=x) for k,x in drafts.items()},"4B":cache["data"],
                "0.5":benchmark(prev.polish,drafts,1),"0.6":benchmark(model.polish,drafts,1)}
        field=name not in ("text","voice")
        if field:
            model.format_quantities=False
            result["unformatted"]=benchmark(model.polish,drafts,1)
            model.format_quantities=True
        report["timing"][name]={k:round(median(v["ms"] for v in vals.values()),2)
                                for k,vals in result.items() if k!="asr"}
        for i,r in enumerate(rows):
            r["output"]={k:v[str(i)]["text"] for k,v in result.items()}
            if not field:
                r["exact"]={k:key(t)==key(r["expected"]) for k,t in r["output"].items()}
                r["id"]=str(len(report["rows"])+1)
                report["rows"].append(r)
        for group in (["all","common-numbers"] if field else ["all",*dict.fromkeys(r["group"] for r in rows)]):
            norm=(lambda x:letters(typeset(x))) if group=="common-numbers" else letters if field else key
            panel_rows=rows if group in ("all","common-numbers") else [r for r in rows if r["group"]==group]
            report["summary"][name+"/"+group]={k:metrics(panel_rows,k,norm) for k in result}
        folder={"break":"break-test","alternate":"pcm-test","splice":"splice"}.get(name)
        if name!="text":
            series=json.loads((args.work/folder/"manifest.json").read_text("utf8")) if folder else rows
            report["seconds"][name]=round(sum(r["samples"] for r in series)/16000,3)
        print(name,[(k,x["exact"],x["edits"],x["damage"]) for k,x in report["summary"][name+"/all"].items()],flush=True)
    if len(report["rows"])!=240 or set(r["suite"] for r in report["rows"])!={"voice","text"}:
        raise RuntimeError("Unexpected private entry")
    args.report.write_text(json.dumps(report,ensure_ascii=False,indent=2),"utf8")


if __name__=="__main__":
    p=argparse.ArgumentParser()
    p.add_argument("work",type=Path)
    for name in ("bin","sayit","baseline","model","report"):
        p.add_argument("--"+name,type=Path)
    p.add_argument("--collect",choices=SUITES,nargs="+")
    run(p.parse_args())
