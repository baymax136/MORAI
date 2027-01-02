"""Supervised fine-tuning on a local, verified mT5-small and public text."""
import argparse
from collections import Counter
import hashlib
import json
import math
from pathlib import Path
import random
import time

import numpy as np
import sentencepiece as sp
import torch
from torch.nn import functional as F
from safetensors.torch import save_file, load_file

from codec import BLANK, DELETE, MARKS
from corpus import encode, examples
from network import LIMIT, Polish

HERE = Path(__file__).resolve().parent
BASE = "73fb5dbe4756edadc8fbe8c769b0a109493acf7a"
FILES = {
    "pytorch_model.bin": ("9daa76f0231b96162833ebfee26e886a781b72e0d95ad1a1826b9147a74a939a", 1200794589),
    "spiece.model": ("ef78f86560d809067d12bac6c09f19a462cb3af3f54d2b8acbba26e1433125d6", 4309802),
}


def fetch(base, online, continuation=False):
    import sys
    sys.path.insert(0, str(HERE.parent / "lite"))
    from download import verify, download, ThreadPoolExecutor
    sources = json.loads((HERE.parent / "lite/sources.json").read_text("utf8"))
    fleurs = next(x for x in sources.values() if x["repo"] == "datasets/google/fleurs")
    meta = {name: {"path": name, "hash": digest, "size": size} for name, (digest, size) in FILES.items()}
    base.mkdir(parents=True, exist_ok=True)
    with ThreadPoolExecutor(8) as pool:
        for name in ([] if continuation else list(FILES)) + ["train.tsv", "dev.tsv"]:
            entry = meta[name] if name in FILES else fleurs["files"][name]
            repo = f"google/mt5-small/resolve/{BASE}" if name in FILES else f"{fleurs['repo']}/resolve/{fleurs['revision']}"
            if online:
                download(base / name, entry, f"https://huggingface.co/{repo}/", pool)
            elif not verify(base / name, entry):
                raise ValueError(f"Missing or unverified input {name}, use --fetch")


def lexicon(base):
    proc = sp.SentencePieceProcessor(model_file=str(base / "spiece.model"))
    chars = {"<pad>": 0, "<unk>": 2, "<num>": proc.piece_to_id("1"), "<latin>": proc.piece_to_id("A")}
    for i in range(proc.get_piece_size()):
        piece = proc.id_to_piece(i)
        if len(piece) == 1 and "\u4e00" <= piece <= "\u9fff":
            chars[piece] = i
    return dict(zip(chars, range(len(chars)))), list(chars.values())


def dataset(rows, vocab, actions):
    data = np.zeros((len(rows), 4, 144), dtype=np.int64)
    data[:, 2:, :] = -100
    for i, row in enumerate(rows):
        data[i, :, :len(row)] = encode(row, vocab, actions)
    return torch.from_numpy(data).cuda()


def original(directory):
    path = directory / "MORAI-Polish-0.1.safetensors"
    lex = directory / "model/vocab.json"
    for item, expected in [
        (path, "97dab2b21334bfb2bc8555c86b810f5b6252acce57c9b50ab74582e5cc4774c2"),
        (lex, "00f9d40110a2c1f4730d4d883d2c13a084255618c8629e0b769f015306a0e0ec")
    ]:
        with item.open("rb") as f:
            if hashlib.file_digest(f, "sha256").hexdigest() != expected:
                raise ValueError(f"Expected the verified 0.1 release: {item.name}")
    return json.loads(lex.read_text("utf8")), load_file(str(path))


def distinct_rows(rows, seen):
    for row in rows:
        key = tuple(t[0] for t in row)
        if key not in seen:
            seen.add(key)
            yield row


def train(args):
    start = time.monotonic()
    out, base, seed = args.output, args.base, args.seed
    fetch(base, args.fetch, bool(args.resume))
    if not torch.cuda.is_available() or not torch.cuda.is_bf16_supported():
        raise RuntimeError("A CUDA GPU with BF16 support is required for this recipe")
    torch.manual_seed(seed)
    rng = random.Random(seed)
    torch.set_num_threads(4)
    torch.set_float32_matmul_precision("high")
    out.mkdir(parents=True, exist_ok=True)
    if args.resume:
        from focus import focus_rows
        initial, state = original(args.resume)
        vocab = initial["vocab"]
        seen = set()
        train_rows = list(distinct_rows(focus_rows(base/"train.tsv", seed, args.samples), seen))
        dev = list(distinct_rows(focus_rows(base/"dev.tsv", seed + 1, 1800, True), seen))
    else:
        vocab, indices = lexicon(base)
        train_rows = list(examples(base / "train.tsv", seed, args.samples))
        distinct = {tuple(t[0] for t in row) for row in train_rows}
        dev = [row for row in examples(base / "dev.tsv", seed + 1, 1100, True)
               if tuple(t[0] for t in row) not in distinct]
    counts = Counter(tag for row in train_rows for _, _, tag, _ in row)
    retained = initial["actions"] if args.resume else [BLANK, DELETE]
    actions = retained + sorted(set(counts) - set(retained))
    tags = dict(zip(actions, range(len(actions))))
    config = {"format": 1, "vocab": vocab, "actions": actions, "marks": MARKS, "limit": LIMIT}
    (out / "vocab.json").write_text(json.dumps(config, ensure_ascii=False, separators=(",", ":")), "utf8")
    training = dataset(train_rows, vocab, tags)
    validation = dataset(dev, vocab, tags)
    if args.resume:
        net = Polish.restore(state, vocab, len(actions), len(retained)).cuda()
    else:
        state = torch.load(base / "pytorch_model.bin", weights_only=True, map_location="cpu")
        net = Polish(state, indices, len(actions)).cuda()
    del state
    print("cuda", torch.cuda.get_device_name(), "examples", len(train_rows), "dev", len(dev),
          "actions", len(actions), "params", sum(p.numel() for p in net.parameters()), flush=True)
    # Freeze lexical rows to retain pre-training information for unseen words.
    net.words.weight.requires_grad_(False)
    backbone = [p for name, p in net.named_parameters()
                if name.startswith(("layers.", "bias", "final"))]
    head = [p for name, p in net.named_parameters()
            if name.startswith(("decode.", "observed.", "local.", "context.", "boundary."))]
    rates = (2.5e-5, .00068) if args.resume else (4e-5, .001)
    opt = torch.optim.AdamW([{"params": backbone}, {"params": head}],
                            weight_decay=.005, betas=(.9, .98), fused=True)
    weights = torch.tensor([1., 2.0] + [5.] * (len(tags)-2), device="cuda")
    punct = torch.tensor([1., 3., 3., 4., 5., 5., 5., 5., 6., 6., 6.], device="cuda")
    stats = dict(base="google/mt5-small@" + BASE, device=torch.cuda.get_device_name(),
                 torch=torch.__version__, seed=seed, train=len(train_rows), dev=len(dev),
                 requested=args.samples, batch=args.batch, epochs=args.epochs,
                 weights=sum(p.numel() for p in net.parameters()), tuned=sum(p.numel() for p in backbone+head),
                 trace=[], recipe={name: hashlib.sha256((HERE/name).read_bytes()).hexdigest()
                                    for name in ("train.py", "network.py", "codec.py", "corpus.py")})
    if args.resume:
        stats["recipe"]["focus.py"] = hashlib.sha256((HERE/"focus.py").read_bytes()).hexdigest()
        stats["parent"] = "MORAI-Polish-0.1"
        stats["parentSHA256"] = hashlib.sha256((args.resume / "MORAI-Polish-0.1.safetensors").read_bytes()).hexdigest()
        stats["retainedActions"] = len(retained)
        stats["actions"] = len(actions)
        stats["trainingSources"] = "FLEURS cmn_hans_cn train + generated contrasts and speech repairs"
    batches = {}
    for i, row in enumerate(train_rows):
        batches.setdefault(math.ceil(len(row)/24)*24, []).append(i)
    total = args.epochs * sum(math.ceil(len(group)/args.batch) for group in batches.values())
    step, best = 0, -1
    for epoch in range(1, args.epochs+1):
        net.train()
        schedule = []
        for length, group in batches.items():
            rng.shuffle(group)
            schedule += [(length, group[i:i+args.batch]) for i in range(0, len(group), args.batch)]
        rng.shuffle(schedule)
        for n, batch in schedule:
            step += 1
            decay = min(1., step/100) * (.2 + .8 * math.cos(step/total*math.pi/2))
            for group, rate in zip(opt.param_groups, rates):
                group["lr"] = rate * decay
            src, marks, y, z = training[batch, :, :n].unbind(1)
            opt.zero_grad(set_to_none=True)
            with torch.autocast("cuda", dtype=torch.bfloat16):
                logits = net(src, marks)
                a, b = logits.split([len(tags), len(MARKS)], -1)
                loss = (F.cross_entropy(a.flatten(0, 1), y.flatten(), weights)
                        + .65*F.cross_entropy(b.flatten(0, 1), z.flatten(), punct))
            loss.backward()
            torch.nn.utils.clip_grad_norm_(net.parameters(), 1., error_if_nonfinite=True)
            opt.step()
            if step == 1 or step % 200 == 0:
                print(step, total, "loss", round(loss.item(), 4), "s", round(time.monotonic()-start, 1), flush=True)
        net.eval()
        with torch.inference_mode(), torch.autocast("cuda", dtype=torch.bfloat16):
            pred = torch.cat([net(x[:, 0], x[:, 1]) for x in validation.split(args.batch)])
            edit, mark = (part.argmax(-1) for part in pred.split([len(tags), len(MARKS)], -1))
            gold, bound = validation[:, 2], validation[:, 3]
            def f1(p, y):
                valid = y >= 0
                return (2*((p == y) & (y > 0)).sum() / (((p > 0) & valid).sum()+(y > 0).sum())).item()
            f, g = f1(edit, gold), f1(mark, bound)
            false = ((edit != 0) & (gold == 0)).sum().item() / (gold == 0).sum().item()
            score = .8*f + .2*g - 3*false
            row = dict(epoch=epoch, step=step, editF1=f, punctuationF1=g, falseChange=false,
                       seconds=round(time.monotonic()-start, 2))
            print(row, flush=True)
            stats["trace"].append(row)
            if score > best:
                best = score
                stats["bestEpoch"] = epoch
                save_file({k: v.contiguous() for k, v in net.state_dict().items()}, str(out / "best.safetensors"))
            stats["peakBytes"] = torch.cuda.max_memory_allocated()
            (out / "training.json").write_text(json.dumps(stats, indent=2), "utf8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("base", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--seed", type=int, default=71291)
    parser.add_argument("--samples", type=int, default=26000)
    parser.add_argument("--epochs", type=int, default=5)
    parser.add_argument("--batch", type=int, default=48)
    parser.add_argument("--fetch", action="store_true")
    parser.add_argument("--resume", type=Path, help="Verified 0.1 release containing model/vocab.json and the training checkpoint")
    train(parser.parse_args())
