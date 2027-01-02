"""Fine-tune the RNN-T joint projection. Select on dev only, then score frozen test."""
import argparse
from collections import defaultdict
import hashlib
import json
from pathlib import Path
import random
import shutil
import time

import numpy as np
import onnx
from onnx import numpy_helper
from onnxruntime.quantization import QuantType, quantize_dynamic
from rapidfuzz.distance import Levenshtein
import torch
from torch import nn
from torch.nn.utils.rnn import pad_sequence
import torchaudio

from prepare import session


def data(work):
    splits = defaultdict(list)
    hashes, labels = set(), set()
    for row in (work / "features/manifest.jsonl").read_text("utf8").splitlines():
        info = json.loads(row)
        if info["label"] in labels or info["input"] in hashes:
            raise ValueError("Overlapping examples")
        hashes.add(info["input"])
        labels.add(info["label"])
        with np.load(work / "features" / info["file"], allow_pickle=False) as z:
            splits[info["split"]].append((torch.from_numpy(z["enc"]).float(),
                                         torch.from_numpy(z["dec"]).float(),
                                         torch.from_numpy(z["ids"]), info))
    return splits


def greedy(model, examples):
    # Match streaming transducer decoding (one emission per 40 ms frame).
    decoder = session(model / "decoder.onnx")
    projector = session(model / "joiner.onnx")
    groups = defaultdict(lambda: [0, 0, 0])
    for step in range(0, len(examples), 40):
        part = examples[step:step+40]
        x = pad_sequence([row[0] for row in part], batch_first=True).numpy()
        y = np.tile(np.array([-1, 0], dtype=np.int64), (len(part), 1))
        dec = decoder.run(None, {"y": y})[0]
        hyps = [[] for _ in part]
        for i in range(x.shape[1]):
            results = projector.run(None, {"encoder_out": x[:, i], "decoder_out": dec})[0].argmax(1)
            update = np.flatnonzero((results != 0) & (results != 2))
            if len(update):
                y[update, 0] = y[update, 1]
                y[update, 1] = results[update]
                dec[update] = decoder.run(None, {"y": y[update]})[0]
                for j in update:
                    if i < len(part[j][0]):
                        hyps[j].append(int(results[j]))
        for predicted, (audio, _, ids, meta) in zip(hyps, part):
            actual = ids.tolist()
            for group in ["all", meta["source"], "mixed" if meta["augmentation"] else "clean"]:
                acc = groups[group]
                acc[0] += Levenshtein.distance(predicted, actual)
                acc[1] += len(actual)
                acc[2] += 1
    return {k: dict(errors=a, chars=b, samples=n, cer=round(a/b, 6)) for k, (a,b,n) in groups.items()}


def save(model, base, target):
    target.mkdir(exist_ok=True)
    for file in ["encoder.onnx", "decoder.onnx", "tokens.txt"]:
        if not (target / file).exists():
            shutil.copyfile(base / file, target / file)
    join = onnx.load(str(base / "joiner.onnx"))
    for p in join.graph.initializer:
        t = model.get_parameter(p.name.split(".")[-1]).detach().cpu().numpy()
        p.CopyFrom(numpy_helper.from_array(t, p.name))
    onnx.checker.check_model(join)
    onnx.save(join, str(target / "joiner.onnx"))


def quantize(source, target):
    target.mkdir(exist_ok=True)
    for file in ["encoder.onnx", "decoder.onnx", "tokens.txt"]:
        shutil.copyfile(source / file, target / file)
    dest = target / "joiner.onnx"
    quantize_dynamic(str(source / "joiner.onnx"), str(dest), weight_type=QuantType.QInt8,
                     per_channel=True, op_types_to_quantize=["MatMul", "Gemm"])
    if dest.stat().st_size > 4000000:
        raise ValueError("Joiner was not quantized")
    onnx.checker.check_model(str(dest))


def step_loss(model, rows):
    enc, dec, ids, _ = zip(*rows)
    x, y, z = [pad_sequence(v, batch_first=True).cuda() for v in [enc, dec, ids]]
    frames, sizes = [torch.tensor(list(map(len, v)), dtype=torch.int32, device="cuda") for v in [enc, ids]]
    logits = model(torch.tanh(x.unsqueeze(2) + y.unsqueeze(1)))
    loss = torchaudio.functional.rnnt_loss(logits, z, frames, sizes, blank=0, reduction="none")
    return (loss / sizes).mean()


def score(results):
    return .65 * results["fleurs"]["cer"] + .35 * results["synthetic"]["cer"]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("work", type=Path)
    parser.add_argument("--epochs", type=int, default=3)
    parser.add_argument("--batch", type=int, default=4)
    parser.add_argument("--unrestricted", action="store_true", help="Baseline full projection experiment")
    parser.add_argument("--lr", type=float, default=0.00032)
    args = parser.parse_args()
    work = args.work
    base, tuned, lite = [work / key for key in ["base", "tuned", "lite"]]
    rng = random.Random(1707)
    torch.manual_seed(1707)
    torch.backends.cuda.matmul.allow_tf32 = True
    torch.set_num_threads(1)
    start = time.monotonic()
    samples = data(work)
    train = sorted(samples["train"], key=lambda row: len(row[0]) * len(row[1]))
    model = nn.Linear(512, 5537)
    for p in onnx.load(str(base / "joiner.onnx")).graph.initializer:
        model.get_parameter(p.name.split(".")[-1]).data.copy_(torch.from_numpy(numpy_helper.to_array(p).copy()))
    model.cuda()
    initial = model.weight.detach().clone()
    initial_bias = model.bias.detach().clone()
    # Limit adaptation to domain tokens. Constrain broad speech drift even within
    # this set by selecting a blend with the frozen head on natural speech.
    mask = torch.ones(5537, device="cuda")
    if not args.unrestricted:
        vocab = {s: int(n) for s, n in (r.split() for r in (base / "tokens.txt").read_text("utf8").splitlines())}
        mask.zero_()
        for t in "ABCDEFGHIJKLMNOPQRSTUVWXYZ网络端口连接重试次数间隔超时秒毫缓存服务器数据库部署文件项目版本日志开发配置安装代码程序更新系统运行内存请求错误状态客户端并发测试输入录音按钮识别播放浏览器发送功能":
            if t in vocab:
                mask[vocab[t]] = 1
        for t in "零一二三四五六七八九十百千万点分之":
            mask[vocab[t]] = .25
        for row in train:
            if row[3]["source"] == "authorized":
                mask[row[2].long()] = 1
    meta_mask = int(mask.count_nonzero().item())
    opt = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=0)
    meta = dict(device=torch.cuda.get_device_name(), epochs=args.epochs, batch=args.batch, lr=args.lr,
                trained=meta_mask * 513, restricted=not args.unrestricted, curves=[], test={})
    for key, items in samples.items():
        meta[key + "_data"] = {k: dict(n=sum(row[3]["source"] == k for row in items),
             seconds=round(sum(row[3]["seconds"] for row in items if row[3]["source"] == k), 2))
             for k in sorted({row[3]["source"] for row in items})}
    print(meta)
    meta["base_dev"] = greedy(base, samples["dev"])
    print("baseline dev", meta["base_dev"])
    best = float("inf")
    for epoch in range(args.epochs):
        losses = []
        batches = [train[i:i+args.batch] for i in range(0, len(train), args.batch)]
        rng.shuffle(batches)
        for i, rows in enumerate(batches):
            opt.zero_grad(set_to_none=True)
            loss = step_loss(model, rows)
            loss.backward()
            model.weight.grad.mul_((mask > 0).unsqueeze(1))
            model.bias.grad.mul_(mask > 0)
            nn.utils.clip_grad_norm_(model.parameters(), 2., error_if_nonfinite=True)
            opt.step()
            losses.append(loss.detach().item())
            if i % 100 == 0:
                print("epoch", epoch+1, i, round(np.mean(losses),4), round(time.monotonic()-start,1))
        for fraction in ([1.] if args.unrestricted else [1., .75, .5, .25]):
            projection = nn.Linear(512, 5537, device="cuda")
            with torch.no_grad():
                projection.weight.copy_(torch.lerp(initial, model.weight, mask[:, None] * fraction))
                projection.bias.copy_(torch.lerp(initial_bias, model.bias, mask * fraction))
            save(projection, base, work / "candidate")
            quantize(work / "candidate", work / "dev-int8")
            metrics = greedy(work / "dev-int8", samples["dev"])
            curve = dict(epoch=epoch + 1, fraction=fraction, loss=float(np.mean(losses)), dev=metrics,
                         delta=float((projection.weight.detach()-initial).norm().item()))
            meta["curves"].append(curve)
            print("dev", epoch+1, fraction, metrics["fleurs"]["cer"], metrics["synthetic"]["cer"])
            if not args.unrestricted and metrics["fleurs"]["cer"] > meta["base_dev"]["fleurs"]["cer"] + .003:
                continue
            if score(metrics) < best:
                best = score(metrics)
                meta["selected"] = epoch + 1
                meta["fraction"] = fraction
                save(projection, base, tuned)
    if not np.isfinite(best):
        raise ValueError("No checkpoint passed the natural speech constraint")
    quantize(tuned, lite)
    for name, modeldir in [("baseline", base), ("tuned", tuned), ("int8", lite)]:
        meta["test"][name] = greedy(modeldir, samples["test"])
        print(name, meta["test"][name])
    meta["peak_mib"] = round(torch.cuda.max_memory_allocated() / 1048576)
    meta["elapsed"] = round(time.monotonic() - start, 1)
    meta["manifest"] = hashlib.sha256((work / "features/manifest.jsonl").read_bytes()).hexdigest()
    (work / "training.json").write_text(json.dumps(meta, indent=2), encoding="utf8")


if __name__ == "__main__":
    main()
