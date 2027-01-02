"""Post-selection 0.4 evaluation on new utterances and long passages. Store no private data."""
import argparse
from collections import Counter
from hashlib import sha256
import json
from pathlib import Path
from statistics import median

from compare import Editor, baseline, benchmark, sayit, PACKS
from contrast import key
from judge import layout, frozen
from validation import distance

EVERYDAY="37145d81dd11770fb61f50da0c5d09bb5e84d38067015b95f0e52b93ab803fa9"
LAYOUT="0a68102f0a3edbc1d2b1ad918f868101acc0f939f947b624d687de057d43b095"
ALTERNATIVES="1cef7ef8a1244b129b33973f2bac819383b8eafb14de622a58a11dc87c0595ed"


def contrast_check(old,editor):
    """A separate regression check, never pooled into the initial evaluation."""
    report={}
    for group,cases in frozen("alternatives.json",ALTERNATIVES).items():
        rows=[]
        for case in cases:
            x,y=(case,case) if isinstance(case,str) else case
            out={"0.3":old.polish(x),"0.4":editor.polish(x)}
            rows.append(dict(input=x,expected=y,output=out))
        report[group]=dict(n=len(rows),rows=rows,
            exact={name:sum(key(r["output"][name])==key(r["expected"]) for r in rows)
                   for name in ("0.3","0.4")})
    return report


def cases(work):
    rows=[]
    def add(suite,g,x,y):
        rows.append(dict(id=str(len(rows)+1),suite=suite,group=g,input=x,expected=[y]))
    lines=frozen("everyday.json",EVERYDAY)
    texts=[(g,p[0],p[-1]) for g,v in lines.items() for p in v]
    for g,x,y in texts:
        add("text4",g,x,y)
    clips=json.loads((work/"everyday.json").read_text("utf8"))
    if [(r["group"],r["text"],r["target"],r["speakerId"],r["speed"]) for r in clips]!=[
        (g,x,y,s,v) for s,v in [(7,1.1),(59,1.02)] for g,x,y in texts]:
        raise ValueError("Mismatched voice sources")
    for r in clips:
        if not r["draft"].strip():
            raise ValueError("Empty recognition result")
        add("voice4",r["group"],r["draft"],r["target"])
    for parts in frozen("layout4.json",LAYOUT):
        add("layout4","多段" if len(parts)>1 else "单段","".join(parts),"\n\n".join(parts))
    if len(rows)!=226 or len(texts)!=72:
        raise ValueError("Incomplete panel")
    return rows,clips


def scores(rows,names):
    summary={}
    for suite in ("text4","voice4","layout4"):
        group=[r for r in rows if r["suite"]==suite]
        for category in ["all",*dict.fromkeys(r["group"] for r in group)]:
            part=[r for r in group if category=="all" or r["group"]==category]
            fields=dict(n=len(part))
            for name in names:
                counts=Counter()
                for r in part:
                    ref=key(r["expected"][0])
                    src=key(r["input"])
                    out=key(r["output"][name])
                    before=distance(src,ref)
                    after=distance(out,ref)
                    counts.update(exact=int(out==ref),edits=after,characters=len(ref),
                                  better=int(after<before),worse=int(after>before),
                                  damaged=int(src==ref and out!=ref),empty=int(not out))
                fields[name]={**counts,"cer":round(100*counts["edits"]/counts["characters"],3)}
            summary[suite+"/"+category]=fields
    return summary


def evaluate(args):
    rows,clips=cases(args.work)
    prompts={r["id"]:r["input"] for r in rows}
    results={"asr":{k:dict(text=v) for k,v in prompts.items()}}
    old=baseline(args.baseline)
    editor=Editor(args.model)
    policy=Editor(args.baseline)
    policy.edition="0.4"
    weights=Editor(args.model)
    weights.edition="0.3"
    for name,method in [("0.3",old.polish),("policy",policy.polish),("weights",weights.polish),("0.4",editor.polish)]:
        results[name]=benchmark(method,prompts,1)
        print(name,"done",flush=True)
    args.repeat=1
    args.score_empty=True
    info={}
    for name in PACKS:
        results[name],info[name]=sayit(args,name,prompts)
        print(name,"done",flush=True)
    for r in rows:
        r["output"]={n:data[r["id"]]["text"] for n,data in results.items()}
        r["exact"]={n:key(v)==key(r["expected"][0]) for n,v in r["output"].items()}
    metrics=scores(rows,results)
    bounds={}
    for n in results:
        counts=Counter()
        for row in rows:
            if row["suite"]=="layout4":
                counts.update(layout(row["expected"][0],row["output"][n]))
        bounds[n]={**counts,"f1":round(2*counts["hit"]/max(1,counts["wanted"]+counts["placed"]),4)}
    report=dict(test=EVERYDAY,layoutId=LAYOUT,summary=metrics,layout=bounds,rows=rows,
                ms={n:round(median(v["ms"] for v in data.values()),2) for n,data in results.items() if n!="asr"},
                sha256=sha256((args.model/"morai-polish.onnx").read_bytes()).hexdigest(),
                source={k:sha256(Path(__file__).with_name(k).read_bytes()).hexdigest()
                        for k in ("polish.py","writing.py","codec.py")},
                info=info,seconds=sum(r["samples"] for r in clips)/16000,
                audioHashes=[r["sha256"] for r in clips])
    report["alternatives"]=contrast_check(old,editor)
    args.report.write_text(json.dumps(report,indent=2,ensure_ascii=False)+"\n","utf8")
    for s in ("text4/all","voice4/all","layout4/all"):
        print(s,{n:metrics[s][n]["exact"] for n in results},flush=True)
    print("layout",bounds["0.3"],bounds["0.4"],flush=True)


if __name__=="__main__":
    p=argparse.ArgumentParser()
    for name in ("work","baseline","model","sayit","bin","report"):
        p.add_argument("--"+name,type=Path,required=True)
    evaluate(p.parse_args())
