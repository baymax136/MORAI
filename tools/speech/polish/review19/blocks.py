"""A second condition on the same recordings. Text, timings and cut locations
are never given to the acoustic verifier, except for the concatenated draft.
Keep selection and result files distinct from all earlier panels.
"""
import argparse
from pathlib import Path
import realblocks19 as original
import chunks19
import blockbench19
import stream19
from field19 import digest, load, save

COUNTS = dict(followvoice19=2269, followshort19=243, followturn19=342)
GROUPS = {"replay-" + panel: {panel: n} for panel, n in COUNTS.items()}


def register():
    original.SPLITS = GROUPS
    original.TOTAL = sum(COUNTS.values())
    original.register()


def check(w, sealed=False):
    register()
    info = original.verify(w) if sealed else original.freeze(w)
    info['selector'] = digest(Path(__file__))
    return info


def main():
    if not __debug__:
        raise RuntimeError("Assertions required")
    q = argparse.ArgumentParser()
    for key in ('work', 'parent', 'root', 'sayit'):
        q.add_argument(key, type=Path)
    q.add_argument('task', choices=('seal', 'Qwen', '1.8', '4B', 'verify', 'auto'))
    q.add_argument('--model', type=Path)
    q.add_argument('--version', default='polish19r2')
    a = q.parse_args()
    a.splits = list(GROUPS)
    begin = a.work / 'review-partition-plan.json'
    end = a.work / 'review-partition-inputs.json'
    plan = check(a.work)
    if a.task == 'seal' and not begin.exists():
        save(begin, plan)
    assert load(begin) == plan
    if a.task == 'Qwen':
        chunks19.record(a.work, a.sayit, a.splits)
    elif a.task == '4B':
        stream19.control(a)
    elif a.task == '1.8':
        blockbench19.run(a)
    elif a.task in ('verify', 'auto'):
        proof = check(a.work, sealed=True)
        if a.task == 'verify' and not end.exists():
            save(end, proof)
        assert load(end) == proof
        if a.task == 'auto':
            blockbench19.run(a)
    print('checked', a.task, plan['total'], digest(begin), flush=True)


if __name__ == '__main__':
    main()
