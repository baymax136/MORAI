"""Independent rewrite/retention probes against the released explicit policies."""
from argparse import ArgumentParser
from collections import Counter
import hashlib
import json
from pathlib import Path
import random
import sys
import time

BASE = Path(__file__).resolve().parent
sys.path.insert(0, str(BASE))
import bench_text as bt
import bench_text_confirm as bc
import bench_text_score as sc

FIXTURE = '48e9273eb096a5b60d42bcb9e5b6c751b5fff68c5d8c9e2a1d98ee38cd3b21ce'
RELEASE = 'db11a579ae8449f93f4b58e758f32d2b1f0b3ac4cabb9aaefac7c40e2ef2af10'
PANEL = 'dialogue'
RUNS = ('1.7', '4B', 'refined', 'dialogue')
LABEL = {'1.7': '1.7-revision', '4B': '4B', 'refined': 'refined-revision', 'dialogue': 'dialogue'}


def fixture():
    raw = (BASE/'dialogue_new.json').read_bytes().replace(b'\r\n', b'\n')
    assert hashlib.sha256(raw).hexdigest() == FIXTURE
    rows = json.loads(raw)
    assert len(rows) == len({bt.letters(r['input']) for r in rows}) == 112
    counts = Counter((r['group'], r['category']) for r in rows)
    assert len(counts) == 14 and set(counts.values()) == {8}
    for r in rows:
        clean = r['group'] == 'preserve'
        assert clean == (r['input'] == r['expected']) == (r['obsolete'] is None)
        assert sc.checks(r['input'], r['patterns'], r['obsolete']) == (True, clean)
        assert sc.checks(r['expected'], r['patterns'], r['obsolete']) == (True, True)
    random.Random(7546193).shuffle(rows)
    return {'text': [r['input'] for r in rows]}, rows


def run(args):
    data, _ = fixture()
    prompts = {f'text/{i}': t for i, t in enumerate(data['text'])}
    traces = Counter()
    print('start', args.version, len(prompts), flush=True)
    if args.version == '4B':
        rows, worker = bt.collect_control(args, prompts)
    else:
        if args.version == '1.7':
            obj, revise, worker = bt.model(args)
        else:
            obj, revise, worker = bc.final_model(args)
            if args.version == 'dialogue':
                from dialogue17 import revise
                worker['dialogue'] = bt.digest(args.root/'dialogue17.py')
                assert worker['dialogue'] == RELEASE
        rows = {}
        for i, (key, text) in enumerate(prompts.items(), 1):
            start = time.perf_counter()
            output, stats = revise(obj, text)
            if any(v and k.lower().endswith('fallback') for k, v in stats.items()):
                raise RuntimeError(stats)
            traces.update(stats)
            rows[key] = dict(text=output, ms=round((time.perf_counter()-start)*1000, 3))
            if not i % 32:
                print(args.version, i, flush=True)
    bt.save(bt.cache(args.work, PANEL, args.version),
            dict(inputs=bt.fingerprint(data), worker=worker, rows=rows, trace=traces))
    print('done', args.version, flush=True)


def report(args):
    data, rows = fixture()
    previous = bt.read(args.root/'confirm-text.json')
    workers = {k: previous['models'][k] for k in ('4B', '1.7', 'refined')}
    answers = sc.read_runs(args.work, PANEL, data, RUNS, workers)
    assert workers['dialogue'] == dict(workers['refined'], dialogue=RELEASE)
    assert bt.digest(args.root/'dialogue17.py') == RELEASE
    assert bt.digest(args.root/'explicit_release.py') == workers['refined']['revision']
    assert bt.digest(args.root/'refined17.py') == workers['refined']['engine']
    assert previous['fixture'] == bc.FIXTURE
    earlier = {bt.letters(r[key]) for key in ('input', 'expected') for r in previous['rows']}
    for panel in bt.WRITTEN+sc.VOICE:
        source, meta = bt.batch(args.work, panel, BASE/'blind_text.json')
        earlier.update(bt.letters(t) for items in source.values() for t in items)
        earlier.update(bt.letters(r['expected']) for r in meta)
    assert all(bt.letters(r[key]) not in earlier for r in rows for key in ('input', 'expected'))
    registry = bt.read(args.work/'text-registry.json')
    overlap = {k: sc.overlap({'new': rows}, set(hashes))['new'] for k, hashes in registry.items()}
    assert not any(n for stage in overlap.values() for n in stage.values())
    for i, r in enumerate(rows):
        outputs = {'asr': r['input']}
        for v in RUNS:
            outputs[LABEL[v]] = answers[v][f'text/{i}']['text']
        states = {label: sc.checks(t, r['patterns'], r['obsolete']) for label, t in outputs.items()}
        r.update(output=outputs, ms={}, facts={k: v[0] for k, v in states.items()},
                 resolved={k: v[1] for k, v in states.items()})
    summary, paired, comparisons = {}, {}, {}
    for name, subset in sc.sections(rows).items():
        labels = tuple(subset[0]['output'])
        summary[name] = {v: sc.metric(subset, v) for v in labels}
        paired[name] = {'dialogue vs '+v: sc.paired(subset, 'dialogue', v)
                        for v in ('1.7-revision', '4B', 'refined-revision')}
        # Changed rows and label transitions, independent of extra filler words.
        transitions = {}
        for label in ('1.7-revision', '4B', 'refined-revision'):
            counter = Counter()
            for r in subset:
                a, b = [bt.letters(r['output'][k]) for k in (label, 'dialogue')]
                target = bt.letters(r['expected'])
                before, after = [r['resolved'][k] for k in (label, 'dialogue')]
                counter.update(changed=int(a != b), gained=int(a != target and b == target),
                               lost=int(a == target and b != target),
                               resolvedGain=int(not before and after), resolvedLoss=int(before and not after))
            transitions[label] = counter
        comparisons[name] = transitions
        print(name, {v: [s['exact'], s['facts'], s['resolved'], s['edits']] for v, s in summary[name].items()})
    subtypes = {}
    for category in sorted(set(r['category'] for r in rows)):
        subtypes[category] = {}
        for group in ('revision', 'preserve'):
            subset = [r for r in rows if r['category'] == category and r['group'] == group]
            subtypes[category][group] = {v: sc.metric(subset, v) for v in subset[0]['output']}
    bt.save(args.root/'dialogue-test.json', dict(rows=rows, summary=summary, paired=paired, byCategory=subtypes,
            transitions=comparisons, models=workers, overlap=overlap, fixture=FIXTURE, inputs=bt.fingerprint(data),
            script=bt.digest(Path(__file__))))


if __name__ == '__main__':
    if not __debug__:
        raise RuntimeError('Run without -O')
    p = ArgumentParser(description=__doc__)
    p.add_argument('work', type=Path)
    p.add_argument('version', choices=RUNS+('report',))
    p.add_argument('root', type=Path)
    p.add_argument('--sayit', type=Path)
    args = p.parse_args()
    if args.version == 'report':
        report(args)
    else:
        run(args)

