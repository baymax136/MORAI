"""Frozen second-stage confirmation. Every edit also has a clean paired control."""
from argparse import ArgumentParser
import hashlib
import json
from pathlib import Path
import random
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
import bench_text as bt
import bench_text_score as sc

FIXTURE = '005523d620223dee88cbabcdde2384c7195cd4341a318731e00e01fe12b1616f'
PANEL = 'confirm_new'
RUNS = ('1.7', '4B', 'text', 'refined')


def read_cases(file):
    raw = file.read_bytes().replace(b'\r\n', b'\n').replace(b'\n', b'\r\n')
    assert hashlib.sha256(raw).hexdigest() == FIXTURE
    cases = json.loads(raw)
    assert len(cases) == len(set(bt.letters(c['input']) for c in cases)) == 216
    for i, c in enumerate(cases):
        a, b = map(bt.letters, (c['input'], c['expected']))
        tag = c['group']
        assert (a == b) == (tag in ('preserve', 'intact'))
        if a != b:
            q = cases[i+1]
            assert q['pair'] == c['pair'] and q['input'] == c['expected'] and q['source'] == tag
        if tag.startswith('gap'):
            start, end = c['interval']
            assert b[:start] + b[end:] == a and end-start == int(tag[3:])
        if 'patterns' in c:
            assert sc.checks(c['input'], c['patterns'], c['obsolete']) == (True, tag == 'preserve')
            assert sc.checks(c['expected'], c['patterns'], c['obsolete']) == (True, True)
    random.Random(9899021).shuffle(cases)
    return dict(text=[r['input'] for r in cases]), cases


def final_model(args):
    root = args.root.resolve()
    folder = root / 'model'
    sys.path[:0] = [str(root), str(folder)]
    from refined17 import Editor, revise
    obj = Editor(folder, threads=4, backend='cuda')
    obj.warm()
    obj.semantic.load()
    obj.analyze('帮我查一下明天的车票。')
    assert obj.semantic.provider.device == 'cuda'
    ident = dict(gpu=obj.semantic.provider.name, checkpoint=obj.config['checkpoint'],
                 engine=bt.digest(root/'refined17.py'), revision=bt.digest(root/'explicit_release.py'),
                 scripts=bt.script_identity(folder, 'text'))
    assert ident['engine'] == '94a5078e2441febd588a1bc1400621a1d050258b1ed7705634ccd0e30de516fa'
    assert ident['revision'] == '79f7a6683210697585da07583bae61c34bf0802dfbeed0d3cf007016f6807e03'
    return obj, revise, ident


def run(args):
    data, _ = read_cases(args.fixture)
    prompts = {f'text/{i}': prompt for i, prompt in enumerate(data['text'])}
    print('start', args.version, len(prompts), flush=True)
    if args.version == '4B':
        rows, worker = bt.collect_control(args, prompts)
    else:
        obj, revise, worker = final_model(args) if args.version == 'refined' else bt.model(args)
        rows = {}
        for i, (key, word) in enumerate(prompts.items(), 1):
            rows[key] = bt.infer(obj, revise, word)[0]
            if not i % 48:
                print(args.version, i, flush=True)
    target = bt.cache(args.work, PANEL, args.version)
    bt.save(target, dict(inputs=bt.fingerprint(data), worker=worker, rows=rows))
    print('done', args.version, flush=True)


def report(args):
    drafts, rows = read_cases(args.fixture)
    historical = bt.read(args.root/'scores-text.json')
    workers = historical['models'].copy()
    answers = sc.read_runs(args.work, PANEL, drafts, RUNS, workers)
    final = workers['refined']
    assert final['checkpoint'] == workers['text']['checkpoint']
    assert final['scripts'] == workers['text']['scripts']
    assert final['engine'] == bt.digest(args.root/'refined17.py')
    assert final['revision'] == bt.digest(args.root/'explicit_release.py')
    registry = bt.read(args.work/'text-registry.json')
    overlap = {k: sc.overlap({'new': rows}, set(hashes))['new'] for k, hashes in registry.items()}
    assert not any(n for stage in overlap.values() for n in stage.values())
    prior = set()
    for panel in bt.WRITTEN+sc.VOICE:
        source, old = bt.batch(args.work, panel, bt.HERE/'blind_text.json')
        for items in source.values():
            prior.update(map(bt.letters, items))
        prior.update(bt.letters(r['expected']) for r in old)
    assert not any(bt.letters(r['input']) in prior for r in rows)
    for i, r in enumerate(rows):
        outputs, ms = {'asr': r['input']}, {}
        for v in RUNS:
            answer = answers[v][f'text/{i}']
            outputs[v], ms[v] = answer['text'], answer['ms']
            if v != '4B':
                outputs[v+'-revision'] = answer['revision']
        r.update(output=outputs, ms=ms)
        if 'patterns' in r:
            states = {k: sc.checks(x, r['patterns'], r['obsolete']) for k, x in outputs.items()}
            r.update(facts={k: x[0] for k, x in states.items()}, resolved={k: x[1] for k, x in states.items()})
    clean = {r['pair']: r for r in rows if r['group'] == 'intact'}
    sections = sc.sections(rows)
    for clue in ('fixed', 'echo', 'open'):
        sections['gap-'+clue] = [r for r in rows if r.get('cue') == clue]
    summary, paired = {}, {}
    for group, subset in sections.items():
        summary[group] = {}
        for label in rows[0]['output']:
            result = sc.metric(subset, label)
            def exact(row):
                return bt.letters(row['expected']) == bt.letters(row['output'][label])
            probe = [r for r in subset if r['group'] not in ('intact', 'preserve')]
            result.update(pairs=len(probe), bothExact=sum(exact(r) and exact(clean[r['pair']]) for r in probe))
            summary[group][label] = result
        if group in ('dictation', 'cleanOnly', 'context', 'gap2-8', 'revision', 'preserve'):
            pairs = [('refined', 'text'), ('refined', '1.7'), ('refined', '4B'),
                     ('refined-revision', 'text-revision'), ('refined-revision', '1.7-revision'),
                     ('refined-revision', '4B')]
            paired[group] = {a+' vs '+b: sc.paired(subset, a, b) for a, b in pairs}
            print(group, {k: o['exact'] for k, o in summary[group].items()})
    result = dict(rows=rows, summary=summary, paired=paired, models=workers, overlap=overlap,
                  fixture=FIXTURE, inputs=bt.fingerprint(drafts), script=bt.digest(Path(__file__)))
    bt.save(args.root/'confirm-text.json', result)


if __name__ == '__main__':
    if not __debug__:
        raise RuntimeError('Run without -O')
    p = ArgumentParser(description=__doc__)
    p.add_argument('work', type=Path)
    p.add_argument('version', choices=RUNS+('report',))
    p.add_argument('root', type=Path)
    p.add_argument('--sayit', type=Path)
    p.add_argument('--fixture', type=Path)
    args = p.parse_args()
    if args.fixture is None:
        args.fixture = bt.HERE / 'confirm-new.json'
    if args.version == 'report':
        report(args)
    else:
        run(args)

