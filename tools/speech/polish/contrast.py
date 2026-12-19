"""Offline paired comparison. Only public fixtures and generated audio belong here."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import re
from statistics import median
import unicodedata

from challenge import CASES, compact
from compare import PACKS, baseline, benchmark, sayit, verify
from polish import Editor

FROZEN = "fdadfb787073402f67c054e060db2063ae362e5ec37fd07d92937fddcc94ca41"
HOLDOUT = "b307ff778ded824dec428017da4d99f8e2d95873f6553cccf7c6388baccc72fd"


def key(s):
    return compact(unicodedata.normalize("NFKC", s).casefold())


def load_cases(synthetic):
    data = Path(__file__).with_name("unseen.json").read_bytes().replace(b"\r\n", b"\n")
    audio = json.loads(synthetic.read_text("utf8"))
    if sha256(data).hexdigest() != FROZEN or audio["id"] != FROZEN:
        raise ValueError("The evaluation fixtures have changed")
    groups = json.loads(data)
    prompts = groups.pop("合成录音")
    rows = []

    def add(suite, group, source, target, *alts, draft=None):
        rows.append(dict(id=str(len(rows)), suite=suite, group=group,
                         input=source if draft is None else draft, expected=[target or source, *alts]))
    for name, items in groups.items():
        for row in items:
            add("text", name, *row)
    expected = {(speaker, i) for speaker in (3, 58) for i in range(len(prompts))}
    if len(rows) != 60 or len(prompts) != 16 or len(audio["rows"]) != len(expected):
        raise ValueError("Unexpected number of samples")
    for clip in audio["rows"]:
        expected.remove((clip["speakerId"], clip["i"]))
        if not clip["text"].strip() or clip["samples"] < 1:
            raise ValueError("Invalid ASR draft")
        add("voice", str(clip["speakerId"]), *prompts[clip["i"]], draft=clip["text"])
    for row in CASES:
        add("old", *row)
    held = Path(__file__).with_name("holdout.json").read_bytes().replace(b"\r\n", b"\n")
    if sha256(held).hexdigest() != HOLDOUT:
        raise ValueError("Holdout changed")
    for label, samples in json.loads(held).items():
        for item in samples:
            add("holdout", label, *item)
    return rows, [row[0] for row in prompts]


def overlap(base, rows, prompts):
    """Independent check, after training. Never pass test material to a training process."""
    from corpus import examples
    from focus import focus_rows
    from balance import rows as extra_rows
    from codec import split

    def norm(s):
        return re.sub(r"\W", "", s).casefold()
    texts = [s for row in rows for s in [row["input"], *row["expected"]]] + prompts
    unique = {norm("".join(split(s)[0])) for s in texts}
    report = {"unique": len(unique)}
    for label, items in [
        ("0.1", examples(base/"train.tsv", 71291, 36000)),
        ("0.2", focus_rows(base/"train.tsv", 33271, 50000)),
        ("calibration", extra_rows(base/"train.tsv")),
    ]:
        inputs = {norm("".join(t[0] for t in row)) for row in items}
        report[label] = len(unique & inputs)
    return report


def run(args):
    rows, prompts = load_cases(args.synthetic)
    drafts = {r["id"]: r["input"] for r in rows}
    if args.base:
        counts = overlap(args.base, rows, prompts)
        print("Overlapping complete strings", counts, flush=True)
    else:
        counts = None
    args.repeat = 1
    old = baseline(args.baseline)
    model = Editor(args.model)
    output = {"asr": {k: dict(text=v) for k, v in drafts.items()},
              "0.1": benchmark(old.polish, drafts, 1),
              "raw": benchmark(lambda x: model.polish(x, guarded=False), drafts, 1),
              "MORAI": benchmark(model.polish, drafts, 1)}
    if args.first:
        import importlib.util
        source = verify(args.first/"polish.py", "35277e72f4ea379e83e2f79a26da1bce3575f512789ed7b950cdd65a290ecf8f")
        verify(args.first/"vocab.json", "3d714d25194338032aef4c1a276dae77d3aeeb8b59f099ad806fd3519eabd8e1")
        verify(args.first/"morai-polish.onnx", "a0a7fba364b7cb7ead60cbbdd1e7e552b3cc11d5b22a40f63ed76408bbf5077e")
        spec = importlib.util.spec_from_file_location("polish_first", source)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        output["first"] = benchmark(module.Editor(args.first).polish, drafts, 1)
    info = {}
    for name in PACKS:
        output[name], info[name] = sayit(args, name, drafts)
        print("Finished", name, flush=True)
    for row in rows:
        i = row["id"]
        # Keep the original 30-case benchmark's scoring (including case) unchanged.
        normalize = compact if row["suite"] == "old" else key
        row["output"] = {name: data[i]["text"] for name, data in output.items()}
        allowed = {normalize(s) for s in row["expected"]}
        row["exact"] = {name: normalize(s) in allowed for name, s in row["output"].items()}
    summary = {}
    for suite in ("holdout", "text", "voice", "old"):
        group = [r for r in rows if r["suite"] == suite]
        for label in ["all", *dict.fromkeys(r["group"] for r in group)]:
            part = [r for r in group if label == "all" or r["group"] == label]
            summary[suite + "/" + label] = dict(n=len(part), **{
                name: sum(r["exact"][name] for r in part) for name in output})
    times = {name: median(r["ms"] for r in data.values()) for name, data in output.items() if name != "asr"}
    print(json.dumps(summary, ensure_ascii=False))
    report = dict(id=FROZEN, holdout=HOLDOUT, synthetic=sha256(args.synthetic.read_bytes()).hexdigest(),
                  overlap=counts, info=info, summary=summary, medianMs=times, rows=rows)
    args.report.write_text(json.dumps(report, ensure_ascii=False, indent=2)+"\n", "utf8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    for field in ("model", "baseline", "bin", "sayit", "synthetic", "report"):
        parser.add_argument("--"+field, type=Path, required=True)
    parser.add_argument("--base", type=Path)
    parser.add_argument("--first", type=Path, help="Optional archived first pass of 0.2")
    run(parser.parse_args())
