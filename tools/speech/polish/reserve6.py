"""Independent post-fix checks, always using the recorded release graph and policy."""
from argparse import ArgumentParser
import json
from hashlib import sha256
from pathlib import Path

from bench5 import metrics
from compare import benchmark,baseline,Editor,sayit
from contrast import key
from judge import frozen

FINGERPRINT="16a1b1e4dc7ca585709ff06300be5c55693a198d5e9faa0bebb1c37f2b11b53a"
FROZEN={
    "clause_policy.py":"cd88c4b45389269dab1716db25182bfccbc1156b252a0bdb910e5072d93e4610",
    "polish.py":"8cb8436580aaa343677b0293232efa7ad0cbebed16f47e3c1fff9af309392b14"
}


def rows(work):
    cases=frozen("reserve6.json",FINGERPRINT)
    samples=[(group,p[0],p[-1]) for group,seq in cases.items() for p in seq]
    clips=json.loads((work/"extra6.json").read_text("utf8"))
    if len(samples)!=40 or len(clips)!=40:
        raise ValueError("Missing reserve items")
    data=[dict(group=g,input=x,expected=y,suite="extraText") for g,x,y in samples]
    for r,s in zip(clips,samples):
        if (r["speakerId"]!=59 or r["speed"]!=1.16 or not r["draft"].strip() or
                (r["group"],r["text"],r["target"])!=s):
            raise ValueError("Audio challenge mismatch")
        data.append(dict(group=s[0],input=r["draft"],expected=s[2],suite="extraVoice",
                         voice=r["speakerId"],audioHash=r["sha256"],samples=r["samples"]))
    return data


def run(args):
    for name,digest in FROZEN.items():
        content=Path(__file__).with_name(name).read_bytes().replace(b"\r\n",b"\n")
        if sha256(content).hexdigest()!=digest:
            raise ValueError("The frozen runtime has changed "+name)
    if sha256((args.model/"vocab.json").read_bytes()).hexdigest()!="639c7feff9e7547fc071d0a33407d21bf821e9d5af6ac615144a74b4e8efe9f6":
        raise ValueError("Different vocabulary")
    data=rows(args.work)
    inputs={str(i):r["input"] for i,r in enumerate(data)}
    args.repeat=1
    args.score_empty=True
    out={"asr":{k:dict(text=x) for k,x in inputs.items()}}
    out["0.6"]=benchmark(Editor(args.model).polish,inputs,1)
    out["0.5"]=benchmark(baseline(args.baseline).polish,inputs,1)
    out["4B"],info=sayit(args,"4B",inputs)
    for i,r in enumerate(data):
        r["id"]=str(i+241)
        r["output"]={k:v[str(i)]["text"] for k,v in out.items()}
        r["exact"]={k:key(t)==key(r["expected"]) for k,t in r["output"].items()}
    summary={}
    for name in ("extraText","extraVoice"):
        for group in ["all",*dict.fromkeys(x["group"] for x in data)]:
            subset=[r for r in data if r["suite"]==name and (group=="all" or r["group"]==group)]
            summary[name+"/"+group]={k:metrics(subset,k,key) for k in out}
        print(name,[(k,v["exact"],v["edits"]) for k,v in summary[name+"/all"].items()])
    result=dict(test=FINGERPRINT,source=FROZEN,model=sha256((args.model/"morai-polish.onnx").read_bytes()).hexdigest(),
                rows=data,summary=summary,worker=info)
    args.report.write_text(json.dumps(result,ensure_ascii=False,indent=2),"utf8")


if __name__=="__main__":
    parser=ArgumentParser()
    for flag in ("work","model","baseline","bin","sayit","report"):
        parser.add_argument("--"+flag,required=True,type=Path)
    run(parser.parse_args())
