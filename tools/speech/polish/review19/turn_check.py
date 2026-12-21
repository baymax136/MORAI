"""Link the pre-output intent keys to the verified conversation outputs.

Save no utterance, surname, transcription, feature or waveform in the report.
Retain every control, ambiguous example, loss and pre-existing ASR resolution.
"""
import argparse
import sys
from collections import Counter
from pathlib import Path

sys.path.append(str(Path(__file__).resolve().parent))
from gate import D, VERSION
import turnlabels as key
from voice_check import fresh, identity
from trialgate19 import once, revisions, paired
from field19 import load, data, h, digest, letters, fingerprint
from score19 import no_fillers
from intentpanel19 import SYSTEMS, BEFORE, screen, outcome

FILES = {
    "followturn19": "045b189f4a0e326a622ec9c1912c7589b24b639adb78144cb31505951a840e5a",
    "followvoice19": "a7bd9cfb34c8fda339b5934ba434374282f9ec0de85fa944a2046767eb8c2223",
    "finaloral19": "96b6792a31e57ed18f7a9394d8aaafa510f09731994600c5f536e274dd3ba5fb",
}


def read_labels(a, name):
    if name == "finaloral19":
        path = a.work/'intent-last-labels.json'
        labels = screen(data(a.work, name), a)
        check = outcome
    else:
        notes, path = key.paths(a.work, name)
        labels = key.bind(a.work, name, digest(notes))
        check = key.outcome
    assert load(path) == labels and digest(path) == FILES[name]
    return labels["cases"], check


def compare(rows, clips, codes, check, outputs):
    scores = {k:Counter() for k in SYSTEMS}
    details = []
    counts = Counter(z['group'] for z in codes)
    for code in codes:
        i = code['id']
        row = rows[i]
        group = code['group']
        assert code['ref'] == h(row['expected']) and clips[i]['sha256'] == code['pcm']
        raw = row['input']
        inputs = dict(row['output'], **{k:v[i] for k,v in outputs.items()})
        assert raw == inputs['Qwen']
        if group == 'repair':
            assert check(row['expected'], code) == (True,True)
            have, retired = check(raw, code)
        evidence = {}
        for tag, s in scores.items():
            src = inputs[BEFORE.get(tag,'Qwen')]
            text = inputs[tag]
            same = letters(text) == letters(raw)
            kept = letters(text) == letters(src)
            s.update(n=1, changed=int(not same), stageChange=int(not kept))
            e = dict(unchanged=same, stageIntact=kept)
            if group == 'repair':
                got, old = check(text,code)
                resolved = got and not old
                both = have and retired
                start = have and not retired
                s.update(repairs=1, required=int(got), bothAtInput=int(both), resolved=int(resolved),
                         fromBoth=int(both and resolved), lostRequired=int(have and not got),
                         keptBoth=int(got and old), alreadyFinal=int(start),
                         afterEdit=int(resolved and not same), editedUnresolved=int(not same and not resolved),
                         newResolution=int(not start and resolved), lostResolution=int(start and not resolved))
                e.update(required=got, obsolete=old, resolved=resolved)
            else:
                s[group] += 1
                s[group+'Unchanged'] += int(same)
                s[group+'StageIntact'] += int(kept)
                s[group+'NoFillerChange'] += int(no_fillers(src)==no_fillers(text))
            evidence[tag] = e
        details.append(dict(id=i,group=group,systems=evidence))
    return dict(counts=counts, systems=scores, decisions=fingerprint(details))


def run(a, previous=False):
    w = a.work
    a.lock, a.proof = w/'shipLock19.json', w/'proof1293.json'
    book, spec, proof = identity(w,a.root,a.version)
    result = dict(version=a.version, lock=digest(w/'review-lock.json'), assistantOnly=True,
                  method=digest(Path(__file__)), panels={})
    for name in (['finaloral19'] if previous else [D['diagnostic'], key.EXTRA]):
        codes, check = read_labels(a,name)
        clips = data(w,name)
        if previous:
            rows, info = paired(a,name,spec,proof)
        else:
            rows, info, _ = fresh(w,a.version,name,book,spec,proof)
        values, packets = revisions(a,name,info,spec)
        report = compare(rows,clips,codes,check,values)
        report.update(labels=FILES[name], sources=fingerprint(info), stages=fingerprint(packets))
        result['panels'][name] = report
        print(name, dict(report['counts']))
        for tag, stats in report['systems'].items():
            print(tag, *[stats[k] for k in ('resolved','fromBoth','lostRequired','alreadyFinal',
                                            'editedUnresolved','holdStageIntact','ambiguousStageIntact')])
        if previous and a.version == D['base']:
            assert report['systems'] == load(w/'last-intent.json')['systems']
    return result


if __name__ == '__main__':
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('work',type=Path)
    p.add_argument('root',type=Path)
    p.add_argument('version',choices=(D['base'],VERSION))
    p.add_argument('output',type=Path)
    p.add_argument('--previous',action='store_true')
    a = p.parse_args()
    once(a.output,run(a,a.previous))
