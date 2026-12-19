"""Check normalized full inputs and targets. No private audio or worker outputs."""
import argparse
from pathlib import Path
import json
from clause6 import examples
from bench6 import panel
from codec import DELETE,BLANK
from judge import letters
from select6 import rows


def run(work,home,report):
    suite={group:[{letters(x["input"]),letters(x["expected"])} for x in panel(work,group)]
           for group in ("text","voice","field","break")}
    if (work/"extra6.json").is_file():
        from reserve6 import rows as reserve
        for r in reserve(work):
            suite.setdefault(r["suite"],[]).append({letters(r["input"]),letters(r["expected"])})
    wanted=set().union(*(c for sub in suite.values() for c in sub))
    result={"n":{k:len(v) for k,v in suite.items()}}
    def hits(found):
        return {k:sum(bool(row & found) for row in sub) for k,sub in suite.items()}
    tests=rows(home)
    past={letters(t) for r in tests for t in (r["input"],*r["expected"])}
    result["selection"]=hits(past)
    union=set()
    for part in ("language","speech"):
        config=json.loads((home/"morai-polish-05/model/vocab.json").read_text("utf8"))
        dev,train,meta=examples(work,config,part=="speech")
        info=json.loads((work/(part+".json")).read_text("utf8"))
        if len(train)!=info["train"] or meta["digests"]!=info["extra"]["digests"]:
            raise ValueError("Unexpected generated rows")
        for label,source in (("train",train),("dev",dev)):
            found=set()
            for row in source:
                x="".join(w for w,*_ in row)
                y="".join(w if a==BLANK else w+a[1:] if a.startswith("+") else a
                          for w,_,a,_ in row if a!=DELETE)
                found.update(wanted.intersection((letters(x),letters(y))))
            if label=="train":
                union.update(found)
            result[part+"-"+label]=dict(n=len(source),matches=hits(found))
    result["combinedTraining"]=hits(union)
    report.write_text(json.dumps(result,indent=2),"utf8")
    print(result)


if __name__=="__main__":
    p=argparse.ArgumentParser()
    for key in ("work","home","report"):
        p.add_argument(key,type=Path)
    run(**vars(p.parse_args()))
