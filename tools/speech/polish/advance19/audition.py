"""Reference-independent notes on a permutation of all long Han gaps and controls.

Only the selector sees the first Qwen transcript and published reference.
No comparisons or polish output are loaded. Keep notes under WORK only.
"""
import argparse
import random
import re
import sys
from pathlib import Path

sys.path.append(str(Path(__file__).resolve().parent))
from seal_release import VERSION, D, NAMES, checked
from field19 import data, digest, fingerprint, letters, load
from trialgate19 import once
from record19 import load_run
from attributed19 import gaps
import earcheck19


def plan(w, lock):
    rng = random.Random(D["seed"])
    cases = []
    for name in NAMES:
        manifest = data(w, name)
        source = load_run(w, name, "whole")
        controls = []
        for j, (caption, packet) in enumerate(zip(manifest, source["rows"], strict=True)):
            ref = letters(caption["expected"])
            x = letters(packet["heard"][0])
            cost, positions = gaps(ref, x)
            if positions:
                # Keep one preselected interval per recording even for multiple gaps.
                a,b=positions[0] if len(positions)==1 else rng.choice(positions)
            elif not cost and re.fullmatch(r'[一-鿿]{8,80}', ref):
                n = rng.choice([2, 2, 3, 4])
                a = rng.randrange(len(ref)-n+1)
                b = a+n
                if ref.count(ref[a:b]) != 1:
                    continue
            else:
                continue
            length = round(caption["seconds"]*1000)
            center = round((a+b)*length/(2*len(ref)))
            width = min(length, 6850)
            start = min(max(0, center-width//2), length-width)
            item = dict(panel=name, row=j, role="gap" if positions else "intact",
                        sha=caption["sha256"], interval=[a, b], ms=[start, start+width])
            (cases if positions else controls).append(item)
        cases.extend(rng.sample(controls, 8 if name == D["diagnostic"] else 12))
    assert len(cases) == len({v['sha'] for v in cases})
    rng.shuffle(cases)
    return dict(lock=digest(w/'advance-lock.json'), method=digest(Path(__file__)),
                criteria=digest(Path(earcheck19.__file__)), items=cases, order=fingerprint(cases),
                seed=D["seed"], version=lock["version"])


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("work", type=Path)
    p.add_argument("model", type=Path)
    p.add_argument("command", choices=["select", "bind"])
    a = p.parse_args()
    w = a.work
    lock = checked(w, a.model)
    assert lock["version"] == VERSION
    doc = plan(w, lock)
    path = w/'advance-ears.json'
    if a.command == 'select':
        once(path, doc)
        print(len(doc['items']), digest(path))
        return
    assert load(path) == doc
    notes = load(w/'advance-words.json')
    assert all(isinstance(s, str) and s.strip() for s in notes.values())
    earcheck19.ORDER = NAMES
    labels = earcheck19.bind(w, doc["items"], path, notes)
    dest = w / "advance-heard.json"
    once(dest, labels)
    print(len(labels['flags']), digest(dest))


if __name__ == '__main__':
    main()
