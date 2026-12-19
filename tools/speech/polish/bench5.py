"""Offline, same-input comparison. Public field transcripts stay in the scratch folder."""
import argparse
from collections import Counter
from hashlib import sha256
import json
from pathlib import Path
from statistics import median

from compare import Editor,baseline,benchmark,sayit
from contrast import key
from field4 import load
from judge import letters,frozen
from quantities import typeset
from recordings import pairs
from validation import distance

CASES="d952d9a7d84f8d1dfbf234f92b36b47b189051790efa09d18f8f7890cca3b40c"
DRAFTS=["99e4c7dd5b5d648c89aec8e2861d8231cd56d1c563f4f64329ad249ca423f4d9",
        "819d0ec7b7e408c4700a3a0d827f35e2c533d34e641ed499ed57357171199a02"]


def panels(work,extra=False):
    cases=[]
    def add(suite,topic,x,y):
        cases.append(dict(id=str(len(cases)+1),suite=suite,group=topic,input=x,expected=y))
    if extra:
        for x,y in pairs(work,"test"):
            add("alternate","field",x,y)
        return cases
    frozen_text=frozen("spoken5.json",CASES)
    for group,texts in frozen_text.items():
        for line in texts:
            add("text",group,line[0],line[-1])
    clips=json.loads((work/"repetitions.json").read_text("utf8"))
    if len(cases)!=64 or len(clips)!=128:
        raise ValueError("Incomplete panel")
    for i,r in enumerate(clips):
        t=cases[i%64]
        if ((r["group"],r["text"],r["target"])!=(t["group"],t["input"],t["expected"]) or
            (r["speakerId"],r["speed"])!=[(5,1.09),(62,1.04)][i//64] or not r["draft"].strip()):
            raise ValueError("Different utterances")
        add("voice",r["group"],r["draft"],r["target"])
        cases[-1].update(voice=r["speakerId"],audioHash=r["sha256"],samples=r["samples"])
    records,refs,hashes=load(work)
    if hashes!=DRAFTS:
        raise ValueError("Historical field inputs changed")
    for r in records:
        add("field","field",r["text"],refs[r["wav"]])
    return cases


def compare(args,extra=False):
    path=args.work/("alt-4b.json" if extra else "public-4b.json")
    rows=panels(args.work,extra)
    prompts={r["id"]:r["input"] for r in rows}
    digest=sha256(json.dumps(prompts,sort_keys=True).encode()).hexdigest()
    if args.collect:
        args.repeat=1
        args.score_empty=True
        out,info=sayit(args,"4B",prompts)
        path.write_text(json.dumps(dict(data=out,worker=info,sha256=digest)),"utf8")
        print("4B",len(out),"ready",flush=True)
        return
    data=json.loads(path.read_text("utf8"))
    if data["sha256"]!=digest or set(data["data"])!=set(prompts):
        raise ValueError("Benchmark input mismatch")
    return rows,prompts,data


def metrics(rows,name,norm):
    count=Counter()
    for r in rows:
        src,ref,hyp=map(norm,(r["input"],r["expected"],r["output"][name]))
        before=distance(src,ref)
        after=distance(hyp,ref)
        count.update(n=1,edits=after,characters=len(ref),exact=int(ref==hyp),
                     changed=int(hyp!=src),better=int(before>after),worse=int(before<after),
                     damage=int(src==ref and hyp!=ref),empty=int(not hyp))
    return dict(**count,cer=round(100*count["edits"]/count["characters"],3))


def run(args):
    if args.collect:
        return compare(args,args.extra)
    old=baseline(args.baseline)
    current=Editor(args.model)
    report=dict(model=sha256((args.model/"morai-polish.onnx").read_bytes()).hexdigest(),
                test=CASES,inputs=DRAFTS,summary={},rows=[],timing={},clean={},asr={},worker={})
    for extra in [False,True]:
        rows,prompts,cache=compare(args,extra)
        section="alt" if extra else "main"
        report["asr"][section]=cache["sha256"]
        report["worker"][section]=cache["worker"]
        results={"asr":{k:dict(text=t) for k,t in prompts.items()},"4B":cache["data"]}
        results["0.4"]=benchmark(old.polish,prompts,1)
        results["0.5"]=benchmark(current.polish,prompts,1)
        current.format_quantities=False
        results["unformatted"]=benchmark(current.polish,prompts,1)
        current.format_quantities=True
        print(section,"complete",flush=True)
        for r in rows:
            r["output"]={n:res[r["id"]]["text"] for n,res in results.items()}
            r["exact"]={n:key(t)==key(r["expected"]) for n,t in r["output"].items()}
        for s in dict.fromkeys(r["suite"] for r in rows):
            subset=[r for r in rows if r["suite"]==s]
            report["timing"][s]={name:round(median(res[r["id"]]["ms"] for r in subset),2)
                                 for name,res in results.items() if name!="asr"}
            field=s in ("field","alternate")
            for g in ["all"]+([] if field else list(dict.fromkeys(r["group"] for r in subset))):
                group=[r for r in subset if g=="all" or r["group"]==g]
                stats={name:metrics(group,name,letters if field else key) for name in results}
                report["summary"][s+"/"+g]=stats
            if field:
                report["summary"][s+"/common-numbers"]={name:metrics(subset,name,lambda t:letters(typeset(t)))
                                                        for name in results}
                for ver,model in [("0.4",old),("0.5",current)]:
                    report["clean"][s+"/"+ver]=sum(letters(r["expected"])!=letters(model.polish(r["expected"])) for r in subset)
            else:
                report["rows"].extend(subset)
    if len(report["rows"])!=192 or any(r["suite"] not in ("text","voice") for r in report["rows"]):
        raise ValueError("Unexpected material in the public report")
    args.report.write_text(json.dumps(report,indent=2,ensure_ascii=False)+"\n","utf8")
    for s,stats in report["summary"].items():
        if s.endswith("/all"):
            print(s,[(k,v["exact"],v["damage"],v["cer"]) for k,v in stats.items()],flush=True)


if __name__=="__main__":
    p=argparse.ArgumentParser()
    for attr in ("work","bin","sayit","baseline","model","report"):
        p.add_argument("--"+attr,type=Path,required=attr=="work")
    p.add_argument("--extra",action="store_true")
    p.add_argument("--collect",action="store_true")
    run(p.parse_args())
