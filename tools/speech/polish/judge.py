"""Run once after selection. Public field utterances are represented by aggregate scores only."""
import argparse
from collections import Counter
from difflib import SequenceMatcher
from hashlib import sha256
import json
from pathlib import Path
import re
from statistics import median
import unicodedata
from challenge import compact
from compare import Editor, benchmark, sayit, PACKS
from contrast import key
from field import examples
from validation import distance, previous

CASES="6b237851e00cf5d730a1de99d2b2b0acd1718edc408f7de4e2f47e64aab7e6ef"
LONG="50bf26264bb3ada968dc1842b755643e2158a787c9c318abfb8730e3f726b53b"


def frozen(name, digest):
    data=Path(__file__).with_name(name).read_bytes().replace(b"\r\n",b"\n")
    if sha256(data).hexdigest()!=digest:
        raise ValueError(name+" changed")
    return json.loads(data)


def letters(text):
    return re.sub(r"[\W_]+","",unicodedata.normalize("NFKC",text).casefold())


def breaks(text):
    parts=[letters(x) for x in re.split(r"[\r\n]+",text.strip()) if letters(x)]
    return {sum(map(len,parts[:i])) for i in range(1,len(parts))}


def layout(ref,out):
    gold,guess=breaks(ref),breaks(out)
    aligned=set()
    for g,p,n in SequenceMatcher(None,letters(ref),letters(out),autojunk=False).get_matching_blocks():
        for q in guess:
            if p<=q<p+n or (n and q==p+n):
                aligned.add(g+q-p)
    return dict(wanted=len(gold),placed=len(guess),hit=min(len(guess),len(aligned&gold)))


def suites(args):
    out=[]
    def add(suite,group,draft,expected):
        out.append(dict(id=str(len(out)+1),suite=suite,group=group,input=draft,expected=expected))
    for group,cases in frozen("acceptance.json",CASES).items():
        for x,y in cases:
            add("new",group,x,[y or x])
    if len(out)!=100:
        raise ValueError("Incomplete test")
    for blocks in frozen("paragraphs.json",LONG):
        add("layout","长文","".join(blocks),["\n\n".join(blocks)])
    for row in json.loads((args.work/"spoken.json").read_text("utf8")):
        add("audio",row["group"],row["draft"],[row["target"]])
    for row in json.loads((args.baseline.parent/"challenge.json").read_text("utf8"))["rows"]:
        add("previous",row["suite"],row["input"],row["expected"])
    field=args.work/"field"
    refs={k:v for v,k in examples(field).items()}
    clips=json.loads((field/"asr.json").read_text("utf8"))
    manifest=json.loads((field/"manifest.json").read_text("utf8"))
    if [dict((k,v) for k,v in r.items() if k!="text") for r in clips]!=manifest:
        raise ValueError("Changed utterance manifest")
    for clip in clips:
        add("real","FLEURS",clip["text"],[refs[clip["wav"]]])
    if len(out)!=590 or any(not r["input"].strip() for r in out):
        raise ValueError("Incomplete ASR input, inspect failures")
    return out, list(refs.values()), sum(c["samples"] for c in clips)/16000


def evaluate(args):
    cases,clean,duration=suites(args)
    drafts={r["id"]:r["input"] for r in cases}
    old=previous(args.baseline)
    model=Editor(args.model)
    result={"asr":{k:dict(text=v) for k,v in drafts.items()}}
    info={}
    for name,editor in [("0.2",old.polish),("raw",lambda text:model.polish(text,guarded=False)),("0.3",model.polish)]:
        result[name]=benchmark(editor,drafts,1)
        print("Local",name,"done",flush=True)
    args.score_empty=True
    args.repeat=1
    for name in PACKS:
        result[name],info[name]=sayit(args,name,drafts)
        print("Completed",name,"empty outputs",sum(not r["text"] for r in result[name].values()),flush=True)
    for r in cases:
        cid=r["id"]
        r["output"]={name:data[cid]["text"] for name,data in result.items()}
        normalize=letters if r["suite"]=="real" else compact if r["suite"]=="previous" and r["group"]=="old" else key
        accepted={normalize(x) for x in r["expected"]}
        r["exact"]={k:normalize(x) in accepted for k,x in r["output"].items()}
    report=dict(acceptanceId=CASES,layoutId=LONG,info=info,
                modelSHA256=sha256((args.model/"morai-polish.onnx").read_bytes()).hexdigest(),
                medianMs={k:round(median(t["ms"] for t in v.values()),2) for k,v in result.items() if k!="asr"},
                fieldSeconds=round(duration,2),summary={},clean={},field={},layout={})
    for suite in ("new","layout","real","audio","previous"):
        allrows=[r for r in cases if r["suite"]==suite]
        for group in ["all",*dict.fromkeys(r["group"] for r in allrows)]:
            part=[r for r in allrows if group=="all" or r["group"]==group]
            report["summary"][suite+"/"+group]=dict(n=len(part),**{
                name:sum(r["exact"][name] for r in part) for name in result})
    for name in result:
        metrics=Counter()
        field=Counter()
        for r in cases:
            if r["suite"]=="layout":
                metrics.update(layout(r["expected"][0],r["output"][name]))
            if r["suite"]=="real":
                gold=letters(r["expected"][0])
                err=distance(gold,letters(r["output"][name]))
                before=distance(gold,letters(r["input"]))
                field.update(characters=len(gold),edits=err,better=int(err<before),worse=int(err>before),
                             same=int(err==before),empty=int(not r["output"][name]))
        report["layout"][name]={**metrics,"f1":round(2*metrics["hit"]/max(1,metrics["wanted"]+metrics["placed"]),4)}
        report["field"][name]={**field,"cer":round(100*field["edits"]/field["characters"],3)}
    for name,editor in [("0.2",old),("0.3",model)]:
        changed=sum(letters(editor.polish(text))!=letters(text) for text in clean)
        report["clean"][name]=dict(n=len(clean),changed=changed)
    # Do not write the public reading material, references or transcripts of the audio corpus.
    report["rows"]=[r for r in cases if r["suite"]!="real"]
    args.report.write_text(json.dumps(report,ensure_ascii=False,indent=2)+"\n","utf8")
    print("Final",report["summary"]["new/all"],report["clean"],flush=True)


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    for k in ("work","baseline","model","sayit","bin","report"):
        parser.add_argument("--"+k,type=Path,required=True)
    evaluate(parser.parse_args())
