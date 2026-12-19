"""Check complete normalized strings against the selected training path, never writing any text."""
import argparse
import json
from pathlib import Path
import balance
import contextual
import fluency
import practice
from codec import BLANK, DELETE
from corpus import examples
from focus import focus_rows
from judge import letters, suites
from train import distinct_rows


def stages(base):
    train, dev = base/"train.tsv", base/"dev.tsv"
    yield "0.1", examples(train,71291,36000)
    yield "0.2", distinct_rows(focus_rows(train,33271,50000),set())
    yield "calibration", distinct_rows(balance.rows(train),set())
    for name,generate,seed,count,settings in [
        ("coverage",practice.generate,74191,3800,(38241,68000)),
        ("context",contextual.phrases,61028,1900,()),
        ("fluency",fluency.generate,44052,1600,())
    ]:
        seen=set()
        for _ in distinct_rows(generate(dev,seed,count,True),seen):
            pass
        yield name, distinct_rows(generate(train,*settings),seen)


def check(args):
    if args.restarts:
        from bench5 import panels
        from selfrepair import generate
        from retune import SEED,COUNT
        panel=panels(args.work)
        cases=[dict(suite=r["suite"],input=r["input"],expected=[r["expected"]])
               for r in panel if r["suite"]!="field"]
        clean=[r["expected"] for r in panel if r["suite"]=="field"]
    elif args.conversation:
        from evaluate4 import cases as new_panel
        from field import examples as field_text
        from selfrepair import generate
        from retune import SEED,COUNT
        cases,_=new_panel(args.work)
        clean=list(field_text(args.work/"field"))
    else:
        cases,clean,_ = suites(args)
    by_suite = {}
    for row in cases:
        if row["suite"] in {"new","layout","real","audio","text4","voice4","layout4","text","voice"}:
            group = by_suite.setdefault(row["suite"],[])
            group.append({letters(x) for x in [row["input"],*row["expected"]]})
    by_suite["clean"] = [{letters(x)} for x in clean]
    for name in ("dictation","audit"):
        source=args.work/(name+".json")
        if source.exists():
            by_suite[name]=[{letters(row[k]) for k in ("text","target","draft")}
                            for row in json.loads(source.read_text("utf8"))]
    wanted = set().union(*(x for group in by_suite.values() for x in group))
    result = {"n":{k:len(v) for k,v in by_suite.items()},"stages":{}}
    total = set()
    def counts(found):
        return {k:sum(bool(x & found) for x in v) for k,v in by_suite.items()}
    def training():
        base=args.work/"mt5"
        yield from stages(base)
        if args.conversation or args.restarts:
            seen=set()
            for _ in distinct_rows(generate(base/"dev.tsv",SEED+1,2480,True),seen):
                pass
            yield "conversation",distinct_rows(generate(base/"train.tsv",SEED,COUNT),seen)
        if args.restarts:
            import fit5,heard,restarts
            seen=set()
            for _ in distinct_rows(restarts.generate(base/"dev.tsv",fit5.SEED+1,2200,True),seen):
                pass
            yield "restarts",distinct_rows(restarts.generate(base/"train.tsv",fit5.SEED,fit5.COUNT),seen)
            spec=json.loads((args.baseline/"vocab.json").read_text("utf8"))
            _,adapted,_=heard.examples(args.work,spec,set())
            yield "speech",iter(adapted)
    for name,rows in training():
        found=set()
        n=0
        for row in rows:
            n+=1
            src = "".join(x[0] for x in row)
            dst = "".join(x if a==BLANK else x+a[1:] if a.startswith("+") else a
                          for x,_,a,_ in row if a!=DELETE)
            found.update(wanted.intersection((letters(src),letters(dst))))
        total.update(found)
        result["stages"][name]=dict(rows=n,overlap=counts(found))
        print(name,n,counts(found),flush=True)
    result["combined"] = counts(total)
    args.report.write_text(json.dumps(result,indent=2)+"\n","utf8")


if __name__=="__main__":
    p=argparse.ArgumentParser()
    p.add_argument("--conversation",action="store_true")
    p.add_argument("--restarts",action="store_true")
    for flag in ("work","baseline","report"):
        p.add_argument("--"+flag,type=Path,required=True)
    check(p.parse_args())
