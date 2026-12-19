"""Pinned public ASR training pairs and separate, previously unused voices."""
import argparse
import io
import hashlib
import json
from pathlib import Path
from random import Random
import sys
import tarfile

REV="70bb2e84b976b7e960aa89f1c648e09c59f894dd"
AUDIO={
    "train":(1771862730,"812346f79314a46347e1ed481c4948626fa63a6220e511907d1ec5860855df68"),
    "dev":(217347747,"3bc33212d5974eef7feb04bc4792458d6cd7e14ff10a1a24772f3c45ea87a822"),
    "test":(525346466,"09d19ad18f5d7e91076880807e866cd16abd924c7052b55f71cdae91714fc166"),
}
SIZES={"train":384,"dev":72,"test":128}


def select(work,fold):
    index=work/("field" if fold=="test" else "mt5")/(fold+".tsv")
    groups={}
    for line in index.read_text("utf8").splitlines():
        parts=line.split("\t")
        text=parts[2].strip()
        if text:
            groups.setdefault(text,[]).append(Path(parts[1]).name)
    index=1 if fold=="test" else 0
    chosen=Random(20261218).sample(sorted(x for x,w in groups.items() if len(w)>index),SIZES[fold])
    return {groups[x][index]:x for x in chosen}


def prepare(work,fold):
    import numpy as np
    import soundfile as sf
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent/"lite"))
    from download import ThreadPoolExecutor, download
    folder=work/("field" if fold=="test" else "audio")
    folder.mkdir(exist_ok=True,parents=True)
    n,sha=AUDIO[fold]
    archive=folder/(fold+".tar.gz")
    with ThreadPoolExecutor(8) as pool:
        download(archive,dict(path=archive.name,size=n,hash=sha),
                 "https://huggingface.co/datasets/google/fleurs/resolve/"+REV+"/data/cmn_hans_cn/audio/",pool)
    refs=select(work,fold)
    if len(refs)!=SIZES[fold]:
        raise ValueError("Duplicate utterance")
    target=work/("pcm-"+fold)
    target.mkdir(exist_ok=True)
    order={wav:i for i,wav in enumerate(refs)}
    rows=[None]*len(order)
    with tarfile.open(archive,"r|gz") as source:
        for member in source:
            name=Path(member.name).name
            if not member.isfile() or name not in order:
                continue
            idx=order.pop(name)
            data,rate=sf.read(io.BytesIO(source.extractfile(member).read()),dtype="float32")
            if rate!=16000 or data.ndim!=1 or not np.isfinite(data).all():
                raise ValueError("Bad waveform")
            pcm=np.rint(data*32768).clip(-32768,32767).astype("<i2").tobytes()
            (target/f"{idx}.pcm").write_bytes(pcm)
            rows[idx]=dict(i=idx,wav=name,samples=len(data),sha256=hashlib.sha256(pcm).hexdigest())
            if not order:
                break
    if order:
        raise ValueError("Missing audio")
    (target/"manifest.json").write_text(json.dumps(rows,indent=2),"utf8")
    print(fold,len(rows),sum(r["samples"] for r in rows)/16000,flush=True)


def pairs(work,fold):
    dest=work/("pcm-"+fold)
    refs=select(work,fold)
    rows=json.loads((dest/"asr.json").read_text("utf8"))
    if (len(rows)!=SIZES[fold] or [r["wav"] for r in rows]!=list(refs)
            or [{k:v for k,v in r.items() if k!="text"} for r in rows]!=json.loads((dest/"manifest.json").read_text("utf8"))):
        raise ValueError("Incomplete transcription")
    return [(r["text"],refs[r["wav"]]) for r in rows]


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("work",type=Path)
    parser.add_argument("fold",choices=list(AUDIO))
    prepare(**vars(parser.parse_args()))
