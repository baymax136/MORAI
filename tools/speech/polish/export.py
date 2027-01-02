"""Export an independently usable CPU model. Quantize dense layers and embeddings."""
import argparse
import json
from pathlib import Path
import shutil

import numpy as np
import onnx
from onnx import numpy_helper, helper
import onnxruntime as ort
from safetensors.torch import load_file
import torch

from network import Polish
from train import fetch
from corpus import CONFUSIONS, examples, encode


def compress(source, dest):
    # Weight-only quantization. The dynamic ranges of different utterances
    # must not interact when padded into the same batch.
    model = onnx.load(source)
    graph = model.graph
    prefix = []
    for item in list(graph.initializer):
        if len(item.dims) != 2 or min(item.dims) < 64:
            continue
        name = item.name
        w = numpy_helper.to_array(item)
        axis = 0 if name == "words.weight" else 1
        scale = np.maximum(np.abs(w).max(axis=1-axis) / 127, np.float32(1e-12))
        packed = np.rint(w / (scale[:, None] if axis == 0 else scale)).clip(-127, 127).astype(np.int8)
        graph.initializer.remove(item)
        keys = []
        for suffix, data in [(".q8", packed), (".scale", scale), (".zero", np.zeros_like(scale, dtype=np.int8))]:
            keys.append(name + suffix)
            graph.initializer.append(numpy_helper.from_array(data, keys[-1]))
        prefix.append(helper.make_node("DequantizeLinear", keys, [name], axis=axis))
    nodes = list(graph.node)
    del graph.node[:]
    graph.node.extend(prefix+nodes)
    onnx.checker.check_model(model)
    onnx.save(model, dest)


def export(base, run, dest):
    torch.set_num_threads(4)
    meta = json.loads((run / "training.json").read_text("utf8"))
    fetch(base, False, True)
    dest.mkdir(parents=True, exist_ok=True)
    fp, quant = run / "fp.onnx", dest / "morai-polish.onnx"
    spec = json.loads((run / "vocab.json").read_text("utf8"))
    vocab = spec["vocab"]
    tags = dict(zip(spec["actions"], range(len(spec["actions"]))))
    net = Polish.restore(load_file(str(run / "best.safetensors")), vocab, len(tags))
    net.eval()
    batch = (torch.ones((2, 24), dtype=torch.long), torch.zeros((2, 24), dtype=torch.long))
    with torch.inference_mode():
        torch.onnx.export(net, batch, str(fp), input_names=["ids", "marks"], output_names=["edits"],
                          dynamic_axes={i: {0: "batch", 1: "length"} for i in ("ids", "marks", "edits")},
                          opset_version=17, dynamo=False)
    compress(fp, quant)
    options = ort.SessionOptions()
    options.intra_op_num_threads = 4
    session = ort.InferenceSession(str(quant), sess_options=options, providers=["CPUExecutionProvider"])
    items = list(examples(base / "dev.tsv", 82126, 300, True))
    if meta.get("parent"):
        from focus import lexicon, focus_rows
        items.extend(focus_rows(base / "dev.tsv", 89193, 360, True))
    if meta.get("release") == "0.3":
        from practice import generate
        items.extend(generate(base / "dev.tsv", 79845, 420, True))
    if meta.get("release") in ("0.4","0.5","0.6"):
        from selfrepair import generate
        items.extend(generate(base / "dev.tsv", 33081, 690, True))
    if meta.get("release") in ("0.5","0.6"):
        from restarts import generate
        items.extend(generate(base / "dev.tsv", 87501, 384, True))
        # Batch similar lengths to avoid spending most of calibration on padding.
        items.sort(key=len)
    diff = np.zeros(2, dtype=int)
    count = 0
    for i in range(0, len(items), 16):
        rows = items[i:i+16]
        n = max(map(len, rows))
        mat = np.zeros((len(rows), 2, n), dtype=np.int64)
        for j, row in enumerate(rows):
            mat[j, :, :len(row)] = encode(row, vocab, tags)[:2]
        ids, marks = mat[:, 0], mat[:, 1]
        with torch.no_grad():
            ref = net(torch.from_numpy(ids), torch.from_numpy(marks)).numpy()
        pred = session.run(None, {"ids": ids, "marks": marks})[0]
        if not np.isfinite(pred).all():
            raise ValueError("Invalid quantized logits")
        for k, sl in enumerate([slice(None, len(tags)), slice(len(tags), None)]):
            diff[k] += ((pred[:, :, sl].argmax(-1) != ref[:, :, sl].argmax(-1)) & (ids > 0)).sum()
        count += int((ids > 0).sum())
    report = dict(units=count, changedEdit=int(diff[0]), changedPunctuation=int(diff[1]),
                  bytes=quant.stat().st_size, ort=ort.__version__)
    print(report, flush=True)
    if max(diff) > count * .02:
        raise ValueError("Quantization changed too many predictions")
    (dest / "quantization.json").write_text(json.dumps(report, indent=2), "utf8")
    # Each newer run carries the complete deployed vocabulary of its parent,
    # including ambiguity labels and literal exclusions. Do not rebuild it
    # from a smaller, earlier dictionary during conversion.
    if meta.get("release") in ("0.4","0.5","0.6"):
        if spec.get("version")!=meta["release"] or not all(spec.get(k) for k in ("preserve","anchors","grammar","confusions")):
            raise ValueError("Missing lexical data for this release")
        for filename in ("vocab.json","training.json"):
            shutil.copyfile(run / filename, dest / filename)
        return
    spec["confusions"] = lexicon()[0] if meta.get("parent") else CONFUSIONS
    if meta.get("parent"):
        spec["version"] = "0.2"
    if meta.get("calibration"):
        # Use only the positive contexts from the public generator. A
        # template can corroborate a model edit but cannot propose one.
        from focus import CONTEXTS
        spec["anchors"] = {
            good: [pattern.split("@") for pattern in positive.split("/")
                   if len(pattern) >= 3 and pattern not in
                   {"当前@", "这个@", "那个@", "自动@", "操作@", "手动@", "重新@", "我的@"}]
            for good, (positive, _) in CONTEXTS.items()
        }
    if meta.get("release") == "0.3":
        from practice import dictionary, patterns, CONTRAST, BLOCK
        spec["version"] = "0.3"
        spec["confusions"] = dictionary()
        spec["anchors"] = {good:[a.split("@") for a in anchors.split() if len(a) >= 3]
                           for good, anchors in patterns().items()}
        spec["preserve"] = {word:[pattern.split("@") for pattern in hints.split()]
                            for _, native in CONTRAST.values() for word, hints in native.items()}
        spec["ambiguous"] = sorted(BLOCK | set(spec["preserve"]))
        if meta.get("contextual"):
            from contextual import OPTIONS
            for word,variants in OPTIONS.items():
                spec["confusions"][word]=sorted(set(spec["confusions"].get(word,()))|set(variants))
            spec["ambiguous"]=sorted(set(spec["ambiguous"])|{"越大"})
        if meta.get("fluency"):
            from fluency import FORMS
            spec["grammar"] = [(tag, a.split(), b.split()) for tag,a,b in FORMS]
            for tag in "的地得":
                spec["confusions"][tag]=[other for other in "的地得" if other!=tag]
    (dest / "vocab.json").write_text(json.dumps(spec, ensure_ascii=False, separators=(",", ":")), "utf8")
    shutil.copyfile(run / "training.json", dest / "training.json")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    for key in ("base", "run", "dest"):
        parser.add_argument(key, type=Path)
    export(**vars(parser.parse_args()))
