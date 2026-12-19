"""Profile CPU threads on fixed, public development text after exporting the chosen graph."""
import argparse
import hashlib
import json
import math
from pathlib import Path
from statistics import median
from time import perf_counter
from polish import Editor


def run(args):
    clips=json.loads((args.work/"spoken.json").read_text("utf8"))
    texts=[c["draft"] for c in clips]
    if len(texts)!=192:
        raise ValueError("Incomplete dev panel")
    samples={"short":texts[::8],"long":["".join(texts[i:i+30]) for i in range(0,161,32)]}
    output={"threads":{},"lengths":{k:[len(x) for x in v] for k,v in samples.items()},
            "modelSHA256":hashlib.sha256((args.model/"morai-polish.onnx").read_bytes()).hexdigest()}
    reference={}
    results={t:{key:[] for key in samples} for t in (4,2,6,8)}
    for threads in (4,2,6,8,8,6,2,4):
        editor=Editor(args.model,threads)
        editor.polish("大家好，先检查一下当前的结果。")
        for group,texts in samples.items():
            for src in texts:
                start=perf_counter()
                value=editor.polish(src)
                results[threads][group].append(1000*(perf_counter()-start))
                if reference.setdefault(src,value)!=value:
                    raise ValueError("Mismatch across thread counts")
        del editor
    for n,groups in results.items():
        output["threads"][n]={}
        for k,times in groups.items():
            output["threads"][n][k]=dict(n=len(times),p50=round(median(times),2),
                p95=round(sorted(times)[math.ceil(len(times)*.95)-1],2))
        print(n,output["threads"][n],flush=True)
    args.report.write_text(json.dumps(output,indent=2)+"\n","utf8")


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    for flag in ("model","work","report"):
        parser.add_argument("--"+flag,type=Path,required=True)
    run(parser.parse_args())
