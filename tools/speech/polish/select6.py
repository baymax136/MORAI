"""Candidate selection uses old panels plus the public development split only."""
import argparse
import json
from pathlib import Path
from hashlib import sha256
from compare import Editor,baseline
from select5 import tasks
from select4 import check
from interrupt6 import load
from bench5 import metrics
from judge import letters
from lexcheck5 import PROBES,SAFE
from contrast import key


def rows(home):
    suite=tasks(home/"morai-polish-03",home/"morai-polish-04")
    previous=json.loads((home/"morai-polish-05"/"benchmark.json").read_text("utf8"))
    for r in previous["rows"]:
        suite.append(dict(suite=r["suite"]+"5",input=r["input"],expected=[r["expected"]],group=r["group"]))
    if len(suite)!=1560:
        raise ValueError("Unexpected regression suite")
    return suite


def evaluate(editor,suite,dev):
    result=check(editor,suite)
    words=[dict(input=x,expected=y,output={"chosen":editor.polish(x)}) for x,y in dev]
    result["dev"]=metrics(words,"chosen",letters)
    lex=[]
    for x,label in PROBES:
        bad=[w for variants in editor.spoken_terms.values() for w,target in variants
             if target==label and w in x]
        if len(bad)!=1:
            raise ValueError(label)
        goal=x.replace(bad[0],label)
        lex.extend([(x,goal),(goal,goal)])
    fixtures=lex+[(x,x) for x in SAFE]
    result["lexical"]=metrics([dict(input=x,expected=y,output={"chosen":editor.polish(x)})
                               for x,y in fixtures],"chosen",key)
    result["utility"]-=result["dev"]["edits"]+6*result["dev"]["damage"]
    result["utility"]+=result["lexical"]["better"]-6*result["lexical"]["damage"]
    return result


def run(work,home,variant,report):
    folder=home/"morai-polish-05"/"model" if variant=="baseline" else work/("model-"+variant)
    editor=baseline(folder) if variant=="baseline" else Editor(folder)
    suite=rows(home)
    data=evaluate(editor,suite,load(work,"dev"))
    data["id"]=variant
    data["model"]=sha256((folder/"morai-polish.onnx").read_bytes()).hexdigest()
    data["vocab"]=sha256((folder/"vocab.json").read_bytes()).hexdigest()
    report.write_text(json.dumps(data,indent=2),"utf8")
    print(variant,1560-len(data["misses"]),data["utility"],data["dev"]["edits"],
          sum(x["damage"] for x in data["scores"].values()),data["scores"]["voice5"],flush=True)


if __name__=="__main__":
    p=argparse.ArgumentParser()
    p.add_argument("work",type=Path)
    p.add_argument("home",type=Path)
    p.add_argument("variant")
    p.add_argument("report",type=Path)
    run(**vars(p.parse_args()))
