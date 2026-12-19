"""Independent second-author test of explicit corrections and preservation.

Run in separate processes, with WORK holding the complete prepared corpus:
    python transfer_bench.py WORK verify OLD_RELEASE
    python transfer_bench.py WORK 1.7 OLD_RELEASE
    python transfer_bench.py WORK 4B SAYIT_BIN --sayit SAYIT_MODELS
    python transfer_bench.py WORK dialogue RELEASE
    python transfer_bench.py WORK transfer RELEASE
    python transfer_bench.py WORK report RELEASE
Each policy sees only one text input at a time, never reference metadata.
"""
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

FIXTURE = '716a7b2c293b69a789b7478f30847c24e6f9b15fed074c55db2a95a6fb179d05'
RELEASE = 'db11a579ae8449f93f4b58e758f32d2b1f0b3ac4cabb9aaefac7c40e2ef2af10'
TRANSFER = 'ec7490f3f3b60b26feb133e1e13ffa9bfc2358e165c00892ff1bef80da946e92'
PANEL = 'transfer'
RUNS = ('1.7', '4B', 'dialogue', 'transfer')
LABEL = {'1.7': '1.7-revision', '4B': '4B', 'dialogue': 'dialogue', 'transfer': 'transfer'}


def fixture():
    raw = (BASE/'transfer_new.json').read_bytes().replace(b'\r\n', b'\n')
    assert hashlib.sha256(raw).hexdigest() == FIXTURE
    rows = json.loads(raw)
    assert len(rows) == len({bt.letters(r['input']) for r in rows}) == 64
    counts = Counter((r['group'], r['category']) for r in rows)
    assert len(counts) == 16 and set(counts.values()) == {4}
    assert {r['group'] for r in rows} == {'revision', 'preserve'}
    assert len({r['category'] for r in rows}) == 8
    for r in rows:
        clean = r['group'] == 'preserve'
        assert clean == (r['input'] == r['expected']) == (r['obsolete'] is None)
        assert sc.checks(r['input'], r['patterns'], r['obsolete']) == (True, clean)
        assert sc.checks(r['expected'], r['patterns'], r['obsolete']) == (True, True)
    random.Random(7134441).shuffle(rows)
    return {'text': [r['input'] for r in rows]}, rows


def verify(work, old, rows):
    import ast
    import echo_text
    import stress_text
    previous = set()

    def add(value):
        if isinstance(value, str):
            previous.add(bt.letters(value))
        elif isinstance(value, list):
            for x in value:
                add(x)
        elif isinstance(value, dict):
            for x in value.values():
                add(x)

    def add_pairs(cases):
        for r in cases:
            add(r['input'])
            add(r['expected'])

    for panel in bt.WRITTEN + sc.VOICE:
        source, meta = bt.batch(work, panel, BASE/'blind_text.json')
        add(source)
        add([r['expected'] for r in meta])
    add_pairs(bc.read_cases(BASE/'confirm-new.json')[1])
    add_pairs(bt.read(BASE/'dialogue_new.json'))
    add_pairs(echo_text.cases(BASE/'echo-new.json'))
    add_pairs(stress_text.cases(work, old)[0])
    # Also catch historical fixtures embedded in earlier Python/JSON sources.
    for path in BASE.parent.rglob('*.json'):
        if path != BASE/'transfer_new.json':
            add(json.loads(path.read_text('utf-8-sig')))
    for path in BASE.parent.rglob('*.py'):
        tree = ast.parse(path.read_text('utf-8-sig'))
        for node in ast.walk(tree):
            if isinstance(node, ast.Constant) and isinstance(node.value, str):
                add(node.value)
    assert all(bt.letters(r[key]) not in previous for r in rows for key in ('input', 'expected'))
    overlap = {}
    for name in ('text-registry.json', 'pairs17-hashes.json'):
        registry = bt.read(work/name)
        overlap[name] = {k: sc.overlap({'new': rows}, set(hashes))['new']
                         for k, hashes in registry.items()}
        assert not any(n for group in overlap[name].values() for n in group.values())
    print('No duplicate inputs or references', overlap)
    return overlap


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
            worker['dialogue'] = bt.digest(args.root/'dialogue17.py')
            assert worker['dialogue'] == RELEASE
            if args.version == 'dialogue':
                import dialogue17 as policy
            else:
                worker['transfer'] = bt.digest(args.root/'transfer17.py')
                assert worker['transfer'] == TRANSFER
                import transfer17 as policy
            assert Path(policy.__file__).resolve().parent == args.root.resolve()
            revise = policy.revise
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
    workers = {k: previous['models'][k] for k in ('4B', '1.7')}
    refined = previous['models']['refined']
    answers = sc.read_runs(args.work, PANEL, data, RUNS, workers)
    assert workers['dialogue'] == dict(refined, dialogue=RELEASE)
    assert workers['transfer'] == dict(workers['dialogue'], transfer=TRANSFER)
    assert bt.digest(args.root/'transfer17.py') == TRANSFER
    assert bt.digest(args.root/'dialogue17.py') == RELEASE
    assert bt.digest(args.root/'explicit_release.py') == refined['revision']
    assert bt.digest(args.root/'refined17.py') == refined['engine']
    assert previous['fixture'] == bc.FIXTURE
    earlier = {bt.letters(r[key]) for key in ('input', 'expected')
               for r in previous['rows'] + bt.read(BASE/'dialogue_new.json')}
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
        paired[name] = {'transfer vs '+v: sc.paired(subset, 'transfer', v)
                        for v in ('1.7-revision', '4B', 'dialogue')}
        # Changed rows and label transitions, independent of extra filler words.
        transitions = {}
        for label in ('1.7-revision', '4B', 'dialogue'):
            counter = Counter()
            for r in subset:
                a, b = [bt.letters(r['output'][k]) for k in (label, 'transfer')]
                target = bt.letters(r['expected'])
                before, after = [r['resolved'][k] for k in (label, 'transfer')]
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
    bt.save(args.root/'transfer-test.json', dict(rows=rows, summary=summary, paired=paired, byCategory=subtypes,
            transitions=comparisons, models=workers, overlap=overlap, fixture=FIXTURE, inputs=bt.fingerprint(data),
            script=bt.digest(Path(__file__))))


if __name__ == '__main__':
    if not __debug__:
        raise RuntimeError('Run without -O')
    p = ArgumentParser(description=__doc__)
    p.add_argument('work', type=Path)
    p.add_argument('version', choices=RUNS+('report', 'verify'))
    p.add_argument('root', type=Path)
    p.add_argument('--sayit', type=Path)
    args = p.parse_args()
    if args.version == 'verify':
        verify(args.work, args.root, fixture()[1])
    elif args.version == 'report':
        report(args)
    else:
        run(args)
