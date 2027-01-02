"""Post-selection paired tests. Compare the same drafts, plus clean controls, without tuning."""
import argparse
from hashlib import sha256
import json
from pathlib import Path

from compare import Editor, PACKS, benchmark, sayit
from contrast import key
from validation import previous, distance

PANEL="d92df72b80ccddaaacb1a0e0f28928ec7c9b74dc39d56ae372ac73498e654dcc"
AUDIT="f8e37e211a9817caa99ac2ace145bcd5829ca9430a1c1f60f057425987e9aade"


def run(args):
    panel,source,speakers,expected=(AUDIT,"audit.json",[(6,1.06),(61,1.15)],60) if args.audit else (
        PANEL,"dictation.json",[(4,1.04),(60,1.12)],36)
    raw=Path(__file__).with_name(source).read_bytes().replace(b"\r\n",b"\n")
    if sha256(raw).hexdigest()!=panel:
        raise ValueError("Dictation set changed")
    cases=[(g,pair[0],pair[-1]) for g,items in json.loads(raw).items() for pair in items]
    voices=json.loads((args.work/source).read_text("utf8"))
    if (len(cases)!=expected or len(voices)!=2*expected or
        [(r["group"],r["text"],r["target"],r["speakerId"],r["speed"]) for r in voices]!=
        [(g,x,y,s,v) for s,v in speakers for g,x,y in cases] or
        any(not r["draft"] for r in voices)):
        raise ValueError("Unexpected voice samples")
    rows=[]
    def add(suite,group,x,y):
        rows.append(dict(id=str(len(rows)+1),suite=suite,group=group,input=x,expected=[y]))
    for g,x,y in cases:
        add("transcript",g,x,y)
    for r in voices:
        add("dictation",r["group"],r["draft"],r["target"])
    prompts={r["id"]:r["input"] for r in rows}
    args.score_empty=True
    args.repeat=1
    results={"asr":{k:dict(text=v) for k,v in prompts.items()}}
    for label,editor in [("0.2",previous(args.baseline)),("raw",Editor(args.model)),("0.3",Editor(args.model))]:
        results[label]=benchmark(lambda x:editor.polish(x,guarded=label!="raw"),prompts,1)
    for tag in PACKS:
        results[tag],_=sayit(args,tag,prompts)
    report=dict(panel=panel,seconds=sum(v["samples"] for v in voices)/16000,
                modelSHA256=sha256((args.model/"morai-polish.onnx").read_bytes()).hexdigest(),
                audioHashes=[r["sha256"] for r in voices],summary={},rows=rows)
    for r in rows:
        r["output"]={k:d[r["id"]]["text"] for k,d in results.items()}
        r["exact"]={k:key(x)==key(r["expected"][0]) for k,x in r["output"].items()}
    for suite in ("transcript","dictation"):
        for kind in ["all",*json.loads(raw)]:
            part=[r for r in rows if r["suite"]==suite and (kind=="all" or r["group"]==kind)]
            result=dict(n=len(part))
            for who in results:
                hits=sum(r["exact"][who] for r in part)
                edits=sum(distance(key(r["expected"][0]),key(r["output"][who])) for r in part)
                length=sum(len(key(r["expected"][0])) for r in part)
                result[who]=dict(exact=hits,cer=round(100*edits/length,3))
            report["summary"][suite+"/"+kind]=result
            print(suite,kind,[result[k]["exact"] for k in results],flush=True)
    args.report.write_text(json.dumps(report,indent=2,ensure_ascii=False)+"\n","utf8")


if __name__=="__main__":
    p=argparse.ArgumentParser()
    for key_name in ("work","baseline","model","sayit","bin","report"):
        p.add_argument("--"+key_name,required=True,type=Path)
    p.add_argument("--audit",action="store_true")
    run(p.parse_args())
