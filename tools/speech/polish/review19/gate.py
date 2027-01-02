"""Seal inference and first observations before opening any second-round results."""
from pathlib import Path
import argparse
import sys

HERE = Path(__file__).resolve().parent
sys.path.append(str(HERE))
import assemble
from field19 import data, digest, fingerprint, load, raw, save
from trialgate19 import guard as primary, once
from record19 import load_run
from bench19 import runtime

D = load(HERE / "design.json")
NAMES = tuple(D["data"])
VERSION = D["run"]
PREVIOUS = "5da0ad1e4131f319dfcc8e074ecc3cd4e2b367473d3275aab0703f4dc659fefe"
SOURCE = ("gate.py", "design.json", "assemble.py", "blocks.py", "written_pair.py",
          "countercheck.py", "select_original.py", "select_short.py", "select_turn.py",
          "safetytest19.json", *(m + ".py" for m in assemble.MODULES))


def inputs(w, name, full):
    method, n = D["data"][name]
    manifest = data(w, name)
    summary = load(w / name / "summary.json")
    assert summary['method'] == digest(HERE / method)
    assert summary["manifest"] == fingerprint(manifest)
    assert summary["total"] == n == len(manifest)
    assert len({m["sha256"] for m in manifest}) == n
    packet = load_run(w, name, 'whole')
    values = [r["heard"] for r in packet["rows"]]
    assert all(len(r) == 3 and all(type(t) is str for t in r) for r in values)
    assert packet["script"] == digest(HERE.parent / "v19" / "record19.py")
    if full:
        total = sum(len(raw(w, m)) for m in manifest)
        assert abs(total / 32000 - summary["seconds"]) < .01
    return dict(n=n, seconds=summary['seconds'], selection=digest(w/name/"summary.json"),
                manifest=summary['manifest'], labels=fingerprint([m['expected'] for m in manifest]),
                observations=fingerprint(values), audio=packet['source'],
                inputs=fingerprint([v[0] for v in values]), backend=packet["backend"],
                source=digest(w / 'observations' / (name + '-whole.json')))


def make(w, root, full=False):
    if not __debug__:
        raise ValueError('Run with assertions enabled')
    arg = argparse.Namespace(lock=w/'shipLock19.json', proof=w/'proof1293.json')
    assert digest(arg.lock) == PREVIOUS
    lock, proof = primary(arg)
    code = {k: digest(HERE / k) for k in SOURCE}
    files = assemble.tree(root)
    spec = load(root / 'budget19.json')
    assert spec["checkpoint"] == assemble.MODEL == lock["model"]
    assert sum(spec["sizes"].values()) == assemble.SIZE == lock["bytes"]
    for k, v in spec["sizes"].items():
        assert (root / 'model' / k).stat().st_size == v
        assert files["model/" + k] == spec["files"][k]
    for m in assemble.MODULES:
        assert (root/'model'/(m+'.py')).read_text('utf-8').rstrip() == (HERE/(m+'.py')).read_text('utf-8').rstrip()
    assert digest(w/'written'/'safetytest19.lock.json') == '6791fe1ff2b8a9b1d737ebb79dade8660b4258f6c0349a75c440ae5571c5f0dd'
    assert digest(w/'review-partition-plan.json') == '0d3633acdd2700017903f1510cc3d8e2cb03389ca99cd7af404308af9959e832'
    written = load(w/'written'/'safetytest19.lock.json')
    assert code["safetytest19.json"] == written['task'] and written['n'] == D['writtenCount']
    inventory = {k: inputs(w, k, full) for k in NAMES}
    keys = [it['sha256'] for k in NAMES for it in data(w, k)]
    assert len(set(keys)) == len(keys) == sum(v["n"] for v in inventory.values())
    assert all(v['backend'] == proof['inputs']['backend'] for v in inventory.values())
    if full:
        prior = {r["sha256"] for k in proof['inputs']['audio'] for r in data(w, k)}
        prior.update(r["sha256"] for r in data(w, 'archive'))
        assert not prior.intersection(keys)
    return dict(version=VERSION, previous=PREVIOUS, code=code, model=assemble.MODEL, bytes=assemble.SIZE,
                runtime=assemble.digest(files), files=runtime(root), count=len(files), audio=inventory,
                partition=digest(w/'review-partition-plan.json'), written=written["content"],
                rules=code["design.json"], capture=fingerprint(sorted(keys)))


def checked(w, root, full=False):
    book = make(w, root, full)
    if load(w/'review-lock.json') != book:
        raise ValueError('Release or input identity changed')
    return book


def main():
    q = argparse.ArgumentParser()
    q.add_argument('task', choices=('preflight','seal','check','all'))
    q.add_argument('work', type=Path)
    q.add_argument('model', type=Path)
    a = q.parse_args()
    book = make(a.work, a.model, a.task != 'check')
    path = a.work / 'review-lock.json'
    if a.task == 'seal':
        once(path, book)
    if a.task != 'preflight':
        assert book == load(path)
        print(digest(path))
    print(book["runtime"], book["files"], book["bytes"], book["count"])


if __name__ == '__main__':
    main()
