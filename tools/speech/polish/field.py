"""Pinned public FLEURS Mandarin test split, never used by the trainer."""
import argparse
import hashlib
import io
import json
from pathlib import Path
import random
import sys
import tarfile

REV = "70bb2e84b976b7e960aa89f1c648e09c59f894dd"
TSV = dict(path="test.tsv", size=491487, hash="3c520b03f63be24c7096021605a95a351038d541")
AUDIO = dict(path="audio/test.tar.gz", size=525346466,
             hash="09d19ad18f5d7e91076880807e866cd16abd924c7052b55f71cdae91714fc166")


def examples(folder):
    # Sample one utterance per unique transcript, with a fixed seed.
    mapping = {}
    for line in (folder / TSV["path"]).read_text("utf8").splitlines():
        fields = line.split("\t")
        text = fields[2].strip()
        if text:
            mapping.setdefault(text, Path(fields[1]).name)
    return mapping


def prepare(folder, remaining=False):
    import numpy as np
    import soundfile as sf
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent/"lite"))
    from download import ThreadPoolExecutor, download
    folder.mkdir(exist_ok=True, parents=True)
    url = f"https://huggingface.co/datasets/google/fleurs/resolve/{REV}/data/cmn_hans_cn/"
    with ThreadPoolExecutor(8) as pool:
        for meta in [TSV, AUDIO]:
            download(folder / Path(meta["path"]).name, meta, url, pool)
    mapping = examples(folder)
    picked = random.Random(64057).sample(sorted(mapping), 128)
    if remaining:
        picked = sorted(set(mapping).difference(picked))
    target = folder / "remaining" if remaining else folder
    target.mkdir(parents=True, exist_ok=True)
    ids = {mapping[text]: i for i, text in enumerate(picked)}
    result = [None]*len(ids)
    with tarfile.open(folder / "test.tar.gz", "r|gz") as archive:
        for part in archive:
            stem = Path(part.name).name
            if not part.isfile() or stem not in ids:
                continue
            data = archive.extractfile(part).read()
            samples, rate = sf.read(io.BytesIO(data), dtype="float32")
            if rate != 16000 or samples.ndim != 1 or not np.isfinite(samples).all():
                raise ValueError("Invalid public audio")
            pcm = np.rint(samples*32768).clip(-32768,32767).astype("<i2").tobytes()
            i = ids.pop(stem)
            (target/f"{i}.pcm").write_bytes(pcm)
            result[i] = dict(i=i, wav=stem, samples=len(pcm)//2, sha256=hashlib.sha256(pcm).hexdigest())
            if not ids:
                break
    if ids:
        raise ValueError("Missing samples")
    (target/"manifest.json").write_text(json.dumps(result, indent=2), "utf8")
    print("FLEURS test", len(mapping), "distinct sentences,", len(result), "utterances", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("folder", type=Path)
    parser.add_argument("--remaining",action="store_true")
    prepare(**vars(parser.parse_args()))
