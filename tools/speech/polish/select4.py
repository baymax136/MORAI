"""Rank the 0.4 release candidates using only previously seen development data."""
import argparse
from collections import Counter
from hashlib import sha256
import json
from pathlib import Path
import time

from challenge import compact
from compare import baseline
from contrast import key
from judge import layout
from polish import Editor
from validation import grammar_cases, safety_cases, distance


def development(parent):
    rows=[]
    for name in ("judgement","dictation","audit"):
        items=json.loads((parent/(name+".json")).read_text("utf8"))["rows"]
        for row in items:
            if name!="judgement":
                row["suite"]=name+"-"+row["suite"]
            rows.append(row)
    rows.extend(dict(suite="safety",group="protection",input=t,expected=[t]) for t in safety_cases())
    rows.extend(dict(suite="grammar",group="particles",**row) for row in grammar_cases())
    if len(rows)!=1110:
        raise ValueError("Incomplete development set")
    return rows


def check(editor,rows):
    stats={}
    errors=[]
    texts={}
    bounds=Counter()
    for i,case in enumerate(rows):
        suite=case["suite"]
        slot=stats.setdefault(suite,Counter())
        norm=compact if case["group"]=="old" else key
        goals=[norm(x) for x in case["expected"]]
        raw=case["input"]
        if raw not in texts:
            texts[raw]=editor.polish(raw)
        output=texts[raw]
        result=norm(output)
        before=norm(raw)
        prior=before in goals
        ok=result in goals
        broken=not ok and prior
        if not ok:
            errors.append(i)
        slot.update(n=1,exact=int(ok),damage=int(broken),fixed=int(ok and not prior),
                    worse=int(not ok and distance(result,goals[0])>distance(before,goals[0])))
        if suite=="layout":
            bounds.update(layout(case["expected"][0],output))
    score=sum(t["fixed"]-5*t["damage"]-t["worse"] for t in stats.values())
    score+=bounds["hit"]-2*(bounds["placed"]-bounds["hit"])-10*stats["safety"]["damage"]
    return dict(scores=stats,boundaries=bounds,utility=score,misses=errors,distinct=len(texts))


def run(parent,work,report):
    rows=development(parent)
    result={}
    for name in ["baseline","100","70","40","0"]:
        folder=parent/"model" if name=="baseline" else work/("model-"+name)
        deadline=time.monotonic()+360
        while not (folder/"training.json").is_file() and time.monotonic()<deadline:
            time.sleep(1)
        editor=baseline(folder) if name=="baseline" else Editor(folder)
        row=check(editor,rows)
        row["modelSHA256"]=sha256((folder/"morai-polish.onnx").read_bytes()).hexdigest()
        result[name]=row
        print(name,row["utility"],row["boundaries"],[(k,v["exact"],v["damage"]) for k,v in row["scores"].items()],flush=True)
        report.write_text(json.dumps(result,indent=2)+"\n","utf8")


if __name__=="__main__":
    p=argparse.ArgumentParser()
    for k in ("parent","work","report"):
        p.add_argument(k,type=Path)
    run(**vars(p.parse_args()))
