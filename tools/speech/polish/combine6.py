"""Bind an exported 0.6 candidate to the verified 0.5 reference graph."""
import argparse
import hashlib
import json
from pathlib import Path
import shutil

ANCHOR="d73328fcc1231e2e874fe39e6110a27110ab2c3047dd6252eadb840c764cc7e2"
PRIOR_VOCAB="bfcf55ad31de2070286ee5b61f867b3ec3f207374032a009f4848e771d4a025b"


def combine(model,parent,target,route=True):
    anchor=parent/"morai-polish.onnx"
    vocab=parent/"vocab.json"
    if (hashlib.sha256(anchor.read_bytes()).hexdigest()!=ANCHOR or
            hashlib.sha256(vocab.read_bytes()).hexdigest()!=PRIOR_VOCAB):
        raise ValueError("Expected 0.5 anchor and vocabulary")
    spec=json.loads((model/"vocab.json").read_text("utf8"))
    old=json.loads(vocab.read_text("utf8"))
    if (spec.get("version")!="0.6" or spec.get("anchor") or
            any(spec[k]!=old[k] for k in ("vocab","marks","limit")) or
            spec["actions"][:len(old["actions"])]!=old["actions"]):
        raise ValueError("Unaligned decoder symbols")
    target.mkdir(parents=True,exist_ok=False)
    for name in ("morai-polish.onnx","training.json","quantization.json"):
        shutil.copyfile(model/name,target/name)
    if route:
        spec["route"]=True
    spec["anchor"]=ANCHOR
    shutil.copyfile(anchor,target/"morai-anchor.onnx")
    (target/"vocab.json").write_text(json.dumps(spec,ensure_ascii=False,separators=(",",":")),"utf8")


if __name__=="__main__":
    p=argparse.ArgumentParser()
    for name in ("model","parent","target"):
        p.add_argument(name,type=Path)
    p.add_argument("--blend",action="store_true")
    args=p.parse_args()
    combine(args.model,args.parent,args.target,not args.blend)
