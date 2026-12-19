"""A short calibration pass with diverse context, literal uses and unrevised speech."""
import argparse
import hashlib
import json
from pathlib import Path
import random
import time

from codec import BLANK, DELETE, MARKS
from focus import CONTEXTS, SLOTS, clean, edits, focus_rows, lexicon

SEED = 49031
SIZE = 22000
# Literal readings already represented by counterexamples in the first pass.
LITERALS = {
    "服务器": ("服务区", "服务期"), "登录": ("登陆",), "连接": ("链接",),
    "重试": ("重视", "重置", "同事", "从事"), "超时": ("超市",), "日志": ("日记",),
    "配置": ("配制",), "权限": ("全线", "全县"), "语音": ("语言",),
    "缓存": ("缓冲",), "响应": ("相应",), "表格": ("表哥",), "设置": ("设备",),
    "会议": ("回忆",), "接口": ("借口",), "字体": ("自体",), "调试": ("调式",),
}
FRAMES = (
    "这边@还能用吗", "你的@在哪里", "谁知道@出了什么问题", "最近一直忙着弄@", "记得问下@这件事",
    "直接选中@就行了", "把@放到后面吧", "之前提到过@", "有个@忘了处理", "接下来确认一下@",
    "我们是不是应该关注@呢", "目前@还需要检查", "现在找不到@了", "@怎么办", "对方说@应该换了",
    "另外两项是@和附件", "还在等@呢", "上一回@有点问题", "暂时不用改@", "先看这里的@再说",
    "@是不是也要改", "老师说这就是@", "他们的@怎么样", "之前提到的@需要再确定一遍",
)
EVAL = ("麻烦了解一下@的情况", "你们究竟找到@没有", "她告诉我@已经好了", "昨天的@处理完了吗")


def rows(path, seed=SEED, size=SIZE, dev=False):
    rng = random.Random(seed)
    pick, chance = rng.choice, rng.random
    pool = sorted({s.split("\t")[2] for s in Path(path).read_text("utf8").splitlines() if s.count("\t") >= 3})
    pool = [s for s in pool if 14 < len(s) <= 65]
    _, tasks = lexicon()
    paired = [task for task in tasks if task[0] in LITERALS]
    starts = ["", "", "对了，", "还有，", "刚才说的", "不用着急，", "他们表示", "昨天开会提到", "我记得", "先别改，"]
    ends = ["。", "。", "，你知道吗？", "，有时间再看。", "，有消息告诉我。", "，不要直接操作。", "，明天再处理。"]
    for _ in range(size):
        row = []
        for _ in range(pick((1, 1, 2, 2, 3))):
            mode = chance()
            if mode < .15:
                row.extend(clean(pick(pool)))
            elif mode < .31:
                nouns, verbs, values = pick(SLOTS[:-1])
                subject, verb = pick(nouns.split("/")), pick(verbs.split())
                a, b = rng.sample(values.split(), 2)
                before = pick(starts) + subject + verb
                if chance() < .27:
                    row.extend(clean(before+a+pick(["，另外一个", "，第二个", "。他说", "，对，另一个"])+verb+b+pick(ends)))
                else:
                    cue = pick(["不对", "我说错了", "我是说", "改一下", "哦不", "应该是", "等等，还是"])
                    if verb in ("改成", "换成", "改为", "调整为") and chance() < .25:
                        cue = "对"  # a very short restart cue with repeated change verb
                    row.extend(clean(before))
                    repair = a+pick(["，", "。", ""])+cue+pick(["，", ""])+verb
                    row.extend([[x, y, DELETE, ""] for x, y, _, _ in clean(repair)])
                    row.extend(clean(b+pick(ends)))
            else:
                good, bads, context, literal = pick(paired if mode < .55 else tasks)
                wrong = pick(bads)
                correct = good
                preserve = good in LITERALS and chance() < .34
                if preserve:
                    wrong = correct = pick(LITERALS[good])
                elif chance() < .17:
                    wrong = good
                frame = pick(EVAL if dev else FRAMES)
                start = pick(starts)
                pos, neg = CONTEXTS.get(good, ("", ""))
                if preserve and neg and chance() < .8:
                    frame = pick(neg.split("/"))
                    if good == "服务器":
                        wrong = correct = "服务期" if any(w in frame for w in ("到期", "延长", "约定", "内")) else "服务区"
                    if good == "重试":
                        wrong = correct = ("重置" if "密码" in frame or "设备" in frame or "账户" in frame
                                           else "同事" if "的@" in frame or "一起" in frame else "重视")
                elif pos and not preserve and chance() < .65:
                    frame = pick(pos.split("/"))
                hints = literal if preserve else context
                if hints and chance() < (.72 if good in LITERALS else .25):
                    start += pick(["要看", "之前有", "关系到", "好像是", "提过", "刚才讨论的是"]) + pick(hints) + pick(["，", "。"])
                s = start + frame + pick(ends)
                row.extend(edits(s.replace("@", wrong), s.replace("@", correct)))
        rate = pick([0, 0, .05, .15, .35, 1])
        for token in row:
            if chance() < rate:
                token[1] = ""
        if 0 < len(row) <= 144:
            yield row
    yield from focus_rows(path, seed + 1, size // 4, dev)


def calibrate(base, parent, dest):
    import torch
    from torch.nn import functional as F
    from safetensors.torch import save_file, load_file
    from train import Polish, dataset, distinct_rows, fetch

    start = time.monotonic()
    fetch(base, False, True)
    torch.manual_seed(SEED)
    torch.set_num_threads(4)
    rng = random.Random(SEED)
    info = json.loads((parent/"training.json").read_text("utf8"))
    for name, sha in info["recipe"].items():
        if hashlib.sha256(Path(__file__).with_name(name).read_bytes().replace(b"\r\n", b"\n")).hexdigest() != sha:
            raise ValueError("Training source changed")
    vocab = json.loads((parent/"vocab.json").read_text("utf8"))
    tokens, tags = vocab["vocab"], {s:i for i,s in enumerate(vocab["actions"])}
    if info.get("parent") != "MORAI-Polish-0.1" or len(tags) != 136 or not torch.cuda.is_bf16_supported():
        raise ValueError("Requires the first fine-tuning pass and a CUDA BF16 GPU")
    seen = set()
    train = list(distinct_rows(rows(base/"train.tsv"), seen))
    dev = list(distinct_rows(rows(base/"dev.tsv", SEED+7, 1500, True), seen))
    training, validation = [dataset(r, tokens, tags) for r in (train, dev)]
    checkpoint = parent/"best.safetensors"
    net = Polish.restore(load_file(str(checkpoint)), tokens, len(tags)).cuda()
    net.words.requires_grad_(False)
    opt = torch.optim.AdamW([p for p in net.parameters() if p.requires_grad], lr=1.2e-5, fused=True)
    weights = torch.tensor([1., 1.4] + [3.]*(len(tags)-2), device="cuda")
    dest.mkdir(exist_ok=False, parents=True)
    (dest/"vocab.json").write_bytes((parent/"vocab.json").read_bytes())
    buckets = {}
    for i, row in enumerate(train):
        buckets.setdefault(((len(row)+23)//24)*24, []).append(i)
    stats = dict(seed=SEED, device=torch.cuda.get_device_name(), train=len(train), dev=len(dev),
                 inputSHA256=hashlib.sha256(checkpoint.read_bytes()).hexdigest(), trace=[], batch=64)
    info["recipe"]["balance.py"] = hashlib.sha256(Path(__file__).read_bytes().replace(b"\r\n", b"\n")).hexdigest()
    info["calibration"] = stats
    best = -1.
    for epoch in range(4):
        if epoch:
            net.train()
            groups = []
            for n, indices in buckets.items():
                rng.shuffle(indices)
                groups.extend((n, indices[i:i+64]) for i in range(0, len(indices), 64))
            rng.shuffle(groups)
            for n, batch in groups:
                x, m, y, z = training[batch, :, :n].unbind(1)
                opt.zero_grad(set_to_none=True)
                with torch.autocast("cuda", dtype=torch.bfloat16):
                    edit, mark = net(x, m).split([len(tags), len(MARKS)], -1)
                    loss = F.cross_entropy(edit.flatten(0, 1), y.flatten(), weights)
                    loss += .25*F.cross_entropy(mark.flatten(0, 1), z.flatten())
                loss.backward()
                torch.nn.utils.clip_grad_norm_(net.parameters(), 1., error_if_nonfinite=True)
                opt.step()
        net.eval()
        with torch.inference_mode(), torch.autocast("cuda", dtype=torch.bfloat16):
            pred = torch.cat([net(x[:, 0], x[:, 1])[:, :, :len(tags)].argmax(-1) for x in validation.split(64)])
            target = validation[:, 2]
            f = (2*((pred == target) & (target > 0)).sum()/((target > 0).sum()+((pred > 0) & (target >= 0)).sum())).item()
            fp = (((pred != 0) & (target == 0)).sum()/(target == 0).sum()).item()
        trace = dict(epoch=epoch, editF1=f, falseChange=fp, seconds=round(time.monotonic()-start, 2))
        stats["trace"].append(trace)
        print(stats["device"], len(train), len(dev), trace, flush=True)
        if f - 4*fp > best:
            best = f - 4*fp
            stats["bestEpoch"] = epoch
            save_file({k:v.contiguous() for k,v in net.state_dict().items()}, str(dest/"best.safetensors"))
        stats["peakBytes"] = torch.cuda.max_memory_allocated()
        (dest/"training.json").write_text(json.dumps(info, indent=2), "utf8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    for field in ("base", "parent", "dest"):
        parser.add_argument(field, type=Path)
    calibrate(**vars(parser.parse_args()))
