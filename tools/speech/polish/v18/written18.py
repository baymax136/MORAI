"""Matched text-only probes and historical replays for MORAI-Polish 1.8."""
from argparse import ArgumentParser
from collections import Counter
import hashlib
import json
from pathlib import Path
import random
import sys
import time

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent/'v17text'))
import bench_text as bt
import bench_text_confirm as bc
import bench_text_score as sc
import dialogue_bench, echo_text, transfer_bench

FROZEN = 'dc12c2583ff2c9d0f08ab8111beb29d8c3c7a921795dfd8ddf1d10dd4628b3ba'
RELEASE = {'revision18.py': '69ce1c25335947067ad034731a12969297e927b3ce0ef6a3d8765d1c7c827815',
           'polish18.py': 'bee9ef2eecc7280d55083105a5747507e822d3ee151b35112fc4665830fbf526'}
MODELS = ('1.7', '4B', '1.8')
LABELS = ('asr', '1.7', '1.7-revision', '4B', '1.8', '1.8-revision')


def fresh(path):
    raw = path.read_bytes().replace(b'\r\n', b'\n')
    assert hashlib.sha256(raw).hexdigest() == FROZEN
    rows = json.loads(raw)
    assert len(rows) == len({bt.letters(r['input']) for r in rows}) == 208
    for i, r in enumerate(rows):
        a, b = bt.letters(r['input']), bt.letters(r['expected'])
        assert (a == b) == (r['group'] in ('preserve', 'intact', 'contrast'))
        if 'patterns' in r:
            assert sc.checks(r['input'], r['patterns'], r['obsolete']) == (True, a == b)
            assert sc.checks(r['expected'], r['patterns'], r['obsolete']) == (True, True)
        if 'interval' in r:
            lo, hi = r['interval']
            assert b[:lo]+b[hi:] == a and hi-lo == int(r['group'][3:])
            assert b.count(r['term']) == 2 and a.count(r['term']) == 1
        if 'pair' in r and a != b:
            control = rows[i+1]
            assert control['pair'] == r['pair'] and control['input'] == r['expected']
    random.Random(181218).shuffle(rows)
    return rows


def history():
    panels = {}
    for name in bt.WRITTEN:
        if name != 'guard':
            panels[name] = bt.written(name, bt.HERE/'blind_text.json')
    panels.update(confirm=bc.read_cases(bt.HERE/'confirm-new.json')[1],
                  dialogue=dialogue_bench.fixture()[1], transfer=transfer_bench.fixture()[1],
                  echo=echo_text.cases(bt.HERE/'echo-new.json'))
    return panels


def fixtures(path):
    panels = {'blind18': fresh(path), **history()}
    past = {bt.letters(r[k]) for key, items in panels.items() if key != 'blind18'
            for r in items for k in ('input', 'expected')}
    past.update(bt.letters(r[k]) for r in bt.written('guard', None) for k in ('input', 'expected'))
    assert not any(bt.letters(r[k]) in past for r in panels['blind18'] for k in ('input', 'expected'))
    return panels


def model(args):
    root = args.root.resolve()
    folder = root/'model'
    sys.path[:0] = [str(root), str(folder)]
    if args.version == '1.7':
        import release17 as ship
        checks = bt.read(root/'final-revision.json')['scripts']
        assert all(bt.digest(root/k) == digest for k, digest in checks.items())
    else:
        import polish18 as ship
        checks = {p.name: bt.digest(p) for p in (Path(ship.__file__), root/'revision18.py')}
        assert checks == RELEASE
    assert Path(ship.__file__).resolve().parent in (root, folder)
    obj = ship.Editor(folder, backend='cuda', threads=4)
    obj.warm()
    obj.semantic.load()
    assert obj.semantic.provider.device == 'cuda'
    info = dict(scripts=checks, model=bt.script_identity(folder, args.version),
                checkpoint=obj.config['checkpoint'], gpu=obj.semantic.provider.name)
    return obj, ship.revise, info


def run(args, panels):
    if args.version != '4B':
        editor, revise, meta = model(args)
    for name, rows in panels.items():
        prompts = {str(i): r['input'] for i, r in enumerate(rows)}
        print('start', args.version, name, len(prompts), flush=True)
        if args.version == '4B':
            values, meta = bt.collect_control(args, prompts)
        else:
            values = {}
            for k, x in prompts.items():
                t0 = time.perf_counter()
                text, stats = editor.analyze(x)
                t1 = time.perf_counter()
                revised, trace = revise(editor, x)
                t2 = time.perf_counter()
                for info in (stats, trace):
                    if any(v and k.lower().endswith('fallback') for k, v in info.items()):
                        raise RuntimeError(info)
                values[k] = dict(text=text, revision=revised, ms=round((t1-t0)*1000, 3),
                                 revisionMs=round((t2-t1)*1000, 3))
        out = args.work/f'written18-{name}-{args.version}.json'
        pending = out.with_suffix('.pending')
        bt.save(pending, dict(worker=meta, inputs=bt.fingerprint(prompts), answers=values))
        pending.replace(out)
        print('done', args.version, name, flush=True)


def score(rows, label):
    answer = sc.metric(rows, label)
    answer.update(verbatim=sum(r['input'] == r['output'][label] for r in rows),
                  verbatimClean=sum(r['input'] == r['expected'] == r['output'][label] for r in rows),
                  rawExact=sum(r['expected'] == r['output'][label] for r in rows))
    return answer


def sections(rows, name):
    groups = {k: v for k, v in sc.sections(rows).items() if v}
    if name == 'blind18':
        groups['contextual'] = [r for r in rows if 'pair' in r and r['group'] != 'intact']
        groups['nearControls'] = groups['intact'] + groups['contrast']
        for cue in ('earlier', 'later'):
            groups['evidence-'+cue] = [r for r in rows if r.get('direction') == cue]
        for tag in ('revision', 'preserve'):
            for category in sorted({r['category'] for r in groups[tag]}):
                groups[tag+'-'+category] = [r for r in groups[tag] if r['category'] == category]
    return groups


def paired(rows, lhs, rhs):
    account = sc.paired(rows, lhs, rhs)
    signals = Counter()
    for r in rows:
        a, b = (r['output'][v] for v in (lhs, rhs))
        x, y = r['input'], r['expected']
        e, f = (bt.letters(v) == bt.letters(y) for v in (a, b))
        signals.update(exactGain=int(e and not f), exactLoss=int(f and not e),
                       literalGain=int(a == x and b != x), literalLoss=int(a != x and b == x))
        if 'resolved' in r:
            left, right = (r['resolved'][v] for v in (lhs, rhs))
            signals.update(resolvedGain=int(left and not right), resolvedLoss=int(right and not left))
    return {**account, **signals}


def joint(rows, groups, scores):
    """Credit a paired repair only when its original counterpart is also intact."""
    intact = {r['pair']: r for r in rows if r['group'] == 'intact'}
    for name, subset in groups.items():
        edits = [r for r in subset if 'pair' in r and r['group'] != 'intact']
        if not edits:
            continue
        for v, scorecard in scores[name].items():
            def exact(r):
                return bt.letters(r['output'][v]) == bt.letters(r['expected'])
            scorecard.update(pairs=len(edits),
                bothExact=sum(exact(r) and exact(intact[r['pair']]) for r in edits),
                pairCleanDamage=sum(not exact(intact[r['pair']]) for r in edits))


def joined(work, name, rows, meta, versions=MODELS):
    inputs = bt.fingerprint({str(i): r['input'] for i, r in enumerate(rows)})
    for r in rows:
        r.update(output={'asr': r['input']}, ms={})
    for v in versions:
        doc = bt.read(work/f'written18-{name}-{v}.json')
        worker = {k: value for k, value in doc['worker'].items() if k != 'loadMs'}
        assert worker['gpu'] and worker == meta.setdefault(v, worker)
        assert doc['inputs'] == inputs and len(doc['answers']) == len(rows)
        for i, r in enumerate(rows):
            answer = doc['answers'][str(i)]
            r['output'][v] = answer['text']
            if v != '4B':
                r['output'][v+'-revision'] = answer['revision']
    for r in rows:
        if 'patterns' in r:
            state = {k: sc.checks(v, r['patterns'], r['obsolete']) for k, v in r['output'].items()}
            r.update(facts={k: v[0] for k, v in state.items()}, resolved={k: v[1] for k, v in state.items()})
    return inputs


def historical(base, summary, panels):
    text = bt.read(base/'replay-text.json')['summary']
    saved = bt.read(base/'final-revision.json')
    revised = saved['summary']
    confirm = bt.read(base/'confirm-text.json')['summary']
    echo = bt.read(base/'echo-text.json')['summary']
    checks = {}

    def compare(name, label, prior, scope='all'):
        current = summary[name][scope][label]
        checks[f'{name}/{scope}/{label}'] = all(current[k] == n for k, n in prior.items() if k in current)
    for name in panels:
        if name in revised:
            compare(name, '1.7-revision', revised[name]['all']['shipped'])
            compare(name, '4B', revised[name]['all']['4B'])
            archived = saved['rows'][name]
            if archived:
                selected = [r for r in panels[name] if r['group'] in ('revision', 'preserve')]
                for v, prior in [('1.7-revision', 'shipped'), ('4B', '4B')]:
                    checks[f'{name}/raw/{v}'] = all(
                        x['draft'] == y['input'] and x['expected'] == y['expected']
                        and x['output'][prior] == y['output'][v]
                        for x, y in zip(archived, selected, strict=True))
        if name in text:
            compare(name, '1.7', text[name]['all']['text'])
    compare('confirm', '1.7', confirm['all']['refined'])
    for section, code in [('gap2-8', 'deleted'), ('gap4-8', 'long'), ('intact', 'intact'), ('preserve', 'preserve')]:
        compare('echo', '1.7', echo[code]['refined'], section)
        compare('echo', '4B', echo[code]['4B'], section)
    return checks


def report(args, panels):
    registry = {k: set(v) for k, v in bt.read(args.work/'registry18.json').items()}
    assert not registry['train'] & registry['dev']
    models, summary, intervals, inputs, overlap = {}, {}, {}, {}, {}
    for name, rows in panels.items():
        inputs[name] = joined(args.work, name, rows, models)
        overlap[name] = {k: sc.overlap({'test': rows}, blocked)['test'] for k, blocked in registry.items()}
        groups = sections(rows, name)
        summary[name] = {k: {v: score(sub, v) for v in LABELS} for k, sub in groups.items()}
        if name == 'blind18':
            joint(rows, groups, summary[name])
        pairs = [('1.8', '1.7'), ('1.8', '4B'), ('1.8', 'asr'),
                 ('1.8-revision', '1.7-revision'), ('1.8-revision', '4B'), ('1.8-revision', 'asr')]
        intervals[name] = {k: {a+' vs '+b: paired(sub, a, b) for a, b in pairs}
                           for k, sub in groups.items() if k in (
                               'all', 'revision', 'preserve', 'gap2-8', 'gap4-8', 'context', 'contextual',
                               'intact', 'nearControls', 'contrast', 'dictation', 'cleanOnly')}
        print(name, {v: s['exact'] for v, s in summary[name]['all'].items()}, flush=True)
    assert not any(n for stage in overlap['blind18'].values() for n in stage.values())
    assert models['1.8']['scripts'] == RELEASE
    for version, root in [('1.7', args.base), ('1.8', args.root)]:
        worker, folder = models[version], root/'model'
        assert worker['model'] == bt.script_identity(folder, version)
        config = bt.read(folder/'generator.json')
        assert worker['checkpoint'] == config['checkpoint']
        assert all(bt.digest(folder/file) == digest for file, digest in config['files'].items())
        for file, digest in worker['scripts'].items():
            assert bt.digest(root/file if (root/file).exists() else folder/file) == digest
    checks = historical(args.base, summary, panels)
    assert all(checks.values()), [k for k, ok in checks.items() if not ok]
    bt.save(args.root/'written18.json', dict(panels=panels, summary=summary, paired=intervals, inputs=inputs,
        overlap=overlap, historyChecks=checks, models=models, fixture=FROZEN, script=bt.digest(Path(__file__))))


if __name__ == '__main__':
    if not __debug__:
        raise RuntimeError('Assertions are required.')
    p = ArgumentParser(description=__doc__)
    p.add_argument('work', type=Path)
    p.add_argument('version', choices=MODELS+('verify', 'report'))
    p.add_argument('root', type=Path)
    p.add_argument('--sayit', type=Path)
    p.add_argument('--base', type=Path)
    p.add_argument('--fixture', type=Path, default=HERE/'blind18.json')
    p.add_argument('--panels', nargs='+')
    args = p.parse_args()
    panels = fixtures(args.fixture)
    if args.version == 'report':
        report(args, panels)
    elif args.version == 'verify':
        print({k: len(v) for k, v in panels.items()})
    else:
        if args.panels:
            panels = {k: panels[k] for k in args.panels}
        run(args, panels)

