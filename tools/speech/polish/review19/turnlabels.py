"""Reference-first repair labels for the second candidate.

Adjudication is by the assistant with access to original audio and transcript.
The cue-selected followvoice subset is an additional exploratory diagnostic.
Do not read system outputs here. Keep source text and judgments in WORK.
"""
from collections import Counter
from pathlib import Path
import argparse
import re
import sys
import unicodedata

sys.path.append(str(Path(__file__).resolve().parent))
from gate import D, checked
from field19 import data, digest, h, fingerprint, letters, load
from trialgate19 import once
from realintent19 import outcome as match
from freshintent19 import RULES as REPAIRS
from select_turn import RULES as STARTS

SCRIPT = Path(__file__).resolve()
EXTRA = "followvoice19"
# Qwen drafts seen when checking a subset of omissions. Keep these out.
PREVIEWED = {1628, 2049, 1646}


def outcome(text, code):
    s = unicodedata.normalize("NFKC", text)
    return match(re.sub(r"(?<=\d)[.:：](?=\d)", "点", s), code)


def selection(w, name):
    clips = data(w, name)
    if name == D["diagnostic"]:
        return list(enumerate(clips))
    assert name == EXTRA
    patterns = list(REPAIRS.values()) + list(STARTS.values())
    return [(i, clip) for i, clip in enumerate(clips)
            if i not in PREVIEWED and any(z.search(letters(clip["expected"])) for z in patterns)]


def paths(w, name):
    tag = "turn" if name == D["diagnostic"] else "extra"
    inputs = "intent" if tag == "turn" else tag
    return w/f"review-{inputs}-notes.json", w/f"review-{tag}-labels.json"


def bind(w, name, notes_hash):
    p, dest = paths(w, name)
    assert digest(p) == notes_hash
    notes = load(p)
    selection_list = selection(w, name)
    assert set(notes) == {str(i) for i, clip in selection_list}
    cases = []
    for i, clip in selection_list:
        row = dict(id=i, ref=h(clip["expected"]), pcm=clip["sha256"])
        val = notes[str(i)]
        if isinstance(val, str):
            assert val in ("hold", "ambiguous")
            row["group"] = val
        else:
            win, old = val
            assert win and old and all(type(z) is list for z in val)
            assert all(type(x) is str and 0 < len(x) <= 96 and not re.search(x, "") for x in win + old)
            row.update(group="repair", required=win, obsolete=old)
            assert outcome(clip["expected"], row) == (True, True), (i, val)
        cases.append(row)
    return dict(lock=digest(w/"review-lock.json"), script=digest(SCRIPT), notes=notes_hash, panel=name,
                cases=cases, assistantOnly=True, order=fingerprint([r["pcm"] for r in cases]))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("work", type=Path)
    parser.add_argument("model", type=Path)
    parser.add_argument("panel", choices=(D["diagnostic"], EXTRA))
    parser.add_argument("notes")
    args = parser.parse_args()
    checked(args.work, args.model)
    doc = bind(args.work, args.panel, args.notes)
    path = paths(args.work, args.panel)[1]
    once(path, doc)
    print(dict(Counter(r["group"] for r in doc["cases"])), digest(path))


if __name__ == "__main__":
    main()
