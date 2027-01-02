"""Independent final explicit-revision probes. All references stay outside inference."""
from argparse import ArgumentParser
from collections import Counter
import hashlib
import json
from pathlib import Path
import random
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import written18 as w

FROZEN = 'c3f6f086f83fcaae53ffc5c8ed4746fb5ac874c085bece752e172a9c2c3352bb'
RELEASE = 'f0072dac54394caa34ded47c2bc356a2320af329136d91aaa85c9ebe9f32a0dc'
MODES = ('1.7', '4B', '1.8', 'final')
LABEL = {'1.7': '1.7-revision', '1.8': '1.8-revision', 'final': 'final', '4B': '4B'}


def questions(path):
    raw = path.read_bytes().replace(b'\r\n', b'\n')
    assert hashlib.sha256(raw).hexdigest() == FROZEN
    rows = json.loads(raw)
    counts = Counter((r['group'], r['difficulty']) for r in rows)
    assert set(counts.values()) == {20} and len(counts) == 4
    assert len(rows) == len({w.bt.letters(r['input']) for r in rows}) == 80
    prior = list(w.fixtures(HERE/'blind18.json').values()) + [w.bt.written('guard', None)]
    old = {w.bt.letters(r[k]) for sub in prior for r in sub for k in ('input', 'expected')}
    for r in rows:
        for k in ('input', 'expected'):
            assert w.bt.letters(r[k]) not in old
            assert w.sc.checks(r[k], r['patterns'], r['obsolete']) == (True, k == 'expected' or r['group'] == 'preserve')
    random.Random(181318).shuffle(rows)
    return rows


def cache(args, version):
    return args.work/f'confirm18-{version}.json'


def run(args, prompts):
    print('start', args.version, len(prompts), flush=True)
    if args.version == '4B':
        values, worker = w.bt.collect_control(args, prompts)
        worker.pop('loadMs', None)
        outputs = {k: item['text'] for k, item in values.items()}
    else:
        editor, revise, worker = w.model(args)
        if args.version == 'final':
            import final18
            assert Path(final18.__file__).resolve() == (args.root/'final18.py').resolve()
            worker['final'] = w.bt.digest(args.root/'final18.py')
            assert worker['final'] == RELEASE
            revise = final18.revise
        outputs = {}
        for k, x in prompts.items():
            text, stats = revise(editor, x)
            if any(v and name.lower().endswith('fallback') for name, v in stats.items()):
                raise RuntimeError(stats)
            outputs[k] = text
    w.bt.save(cache(args, args.version),
              dict(inputs=w.bt.fingerprint(prompts), worker=worker, outputs=outputs))
    print('done', args.version, flush=True)


def report(args, rows, prompts):
    primary = w.bt.read(args.root/'written18.json')
    assert primary['fixture'] == w.FROZEN and all(primary['historyChecks'].values())
    fingerprint = w.bt.fingerprint(prompts)
    registry = w.bt.read(args.work/'registry18.json')
    overlap = {k:w.sc.overlap({'new': rows},set(h))['new'] for k,h in registry.items()}
    assert not any(n for stage in overlap.values() for n in stage.values())
    for r in rows:
        r.update(output={'asr': r['input']}, ms={})
    models = {}
    for v in MODES:
        doc = w.bt.read(cache(args, v))
        assert doc['inputs'] == fingerprint and set(doc['outputs']) == set(prompts)
        reference = primary['models']['1.8' if v == 'final' else v].copy()
        if v == 'final':
            reference['final'] = w.bt.digest(args.root/'final18.py')
            assert reference['final'] == RELEASE
        assert doc['worker'] == reference, f'Inference mismatch for {v}'
        models[v] = doc['worker']
        for i, r in enumerate(rows):
            r['output'][LABEL[v]] = doc['outputs'][str(i)]
    for mode, root in [('1.8', args.root), ('1.7', args.base)]:
        assert models[mode]['model'] == w.bt.script_identity(root/'model', mode)
        assert all(w.bt.digest(root/file) == code for file, code in models[mode]['scripts'].items())
    for r in rows:
        tests = {k:w.sc.checks(x, r['patterns'], r['obsolete']) for k,x in r['output'].items()}
        r.update(facts={k: a for k,(a, _) in tests.items()}, resolved={k: b for k,(_, b) in tests.items()})

    def summarize(items):
        groups = w.sc.sections(items)
        scores = {g:{v:w.score(sub, v) for v in rows[0]['output']} for g,sub in groups.items()}
        pairs = {g:{'final vs '+v:w.paired(sub, 'final', v) for v in ('1.7-revision', '1.8-revision', '4B', 'asr')}
                 for g,sub in groups.items()}
        return dict(summary=scores, paired=pairs)

    combined = summarize(rows)
    levels = {k:summarize([r for r in rows if r['difficulty'] == k]) for k in ('everyday', 'complex')}
    for group, values in combined['summary'].items():
        print(group, {k:[r['exact'],r['resolved'],r['verbatim'],r['edits']] for k,r in values.items()})
        for k,r in values.items():
            for key in ('n','exact','resolved','verbatim','edits'):
                assert sum(item['summary'][group][k][key] for item in levels.values()) == r[key]
    w.bt.save(args.root/'confirm18.json', dict(rows=rows, byDifficulty=levels, models=models, overlap=overlap,
              inputs=fingerprint, fixture=FROZEN, script=w.bt.digest(Path(__file__)), **combined))


if __name__ == '__main__':
    if not __debug__:
        raise RuntimeError('Enable assertions to check frozen inputs')
    p = ArgumentParser(description=__doc__)
    p.add_argument('work', type=Path)
    p.add_argument('version', choices=MODES+('report','verify'))
    p.add_argument('root', type=Path)
    p.add_argument('--base', type=Path)
    p.add_argument('--sayit', type=Path)
    p.add_argument('--fixture', type=Path, default=HERE/'confirm18.json')
    args = p.parse_args()
    rows = questions(args.fixture)
    prompts = {str(i): r['input'] for i, r in enumerate(rows)}
    if args.version == 'report':
        report(args, rows, prompts)
    elif args.version == 'verify':
        print(len(rows), w.bt.fingerprint(prompts))
    else:
        run(args, prompts)

