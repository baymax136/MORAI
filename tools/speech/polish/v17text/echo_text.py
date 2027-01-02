"""Same-turn repeated terminology: paired text-only deletion probes, never pooled with ASR."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import random
import re
import sys

HERE = Path(__file__).resolve()
sys.path.insert(0, str(HERE.parent))
from bench_text import collect_control, digest, fingerprint, letters, model, read, save
from score17 import measure

FIXTURE = '753a22fbbe53e5bc57d3dfb7d2020a955c5f68d5bcb5f6a20e78ece6e033dd64'
VERSIONS = ('1.7', '4B', 'refined')


def cases(path):
    assert sha256(path.read_bytes().replace(b'\r\n', b'\n')).hexdigest() == FIXTURE
    fixture = read(path)
    rows = []
    for i, (left, missing, right, prompt) in enumerate(fixture['gaps']):
        width = 2 + i // 4
        assert len(missing) == width and 1 <= len(left) <= 4 and 1 <= len(right) <= 4
        assert re.fullmatch('[一-鿿]+', left+missing+right)
        before, after = prompt.split('□')
        assert before.endswith(left) and after.startswith(right)
        assert left+missing+right in before[:-len(left)]
        a = len(letters(before))
        full = before + missing + after
        rows.append(dict(input=before+after, expected=full, group='gap'+str(width), interval=(a,a+width)))
        rows.append(dict(input=full, expected=full, group='intact'))
    for text in fixture['preserve']:
        rows.append(dict(input=text, expected=text, group='preserve'))
    assert len(rows) == len(set(letters(r['input']) for r in rows)) == 72
    random.Random(fixture['seed']).shuffle(rows)
    return rows


def run(args):
    rows = cases(args.fixture)
    prompts = {str(i): r['input'] for i, r in enumerate(rows)}
    inputs = fingerprint(prompts)
    def cache(key):
        return args.work / f'echo-{key}.json'
    if args.version == 'report':
        return report(args, rows, inputs, cache)
    if args.version == '4B':
        control, meta = collect_control(args, prompts)
        outputs = [control[str(i)]['text'] for i in range(len(rows))]
    else:
        if args.version == '1.7':
            editor, _, meta = model(args)
        else:
            editor, meta = refined(args.root)
        outputs = []
        for text in prompts.values():
            output, stats = editor.analyze(text)
            assert not any(v and k.lower().endswith('fallback') for k, v in stats.items())
            outputs.append(output)
    save(cache(args.version),dict(inputs=inputs, worker=meta, outputs=outputs))
    print(args.version, len(outputs), inputs, flush=True)


def runtime(root):
    home = root.resolve()
    folder = home / 'model'
    return dict(checkpoint=read(folder/'generator.json')['checkpoint'],
                engine=digest(home/'refined17.py'), explicit=digest(home/'explicit_release.py'),
                scripts=fingerprint({p.name: digest(p) for p in folder.glob('*.py') if p.name!='verify.py'}))


def refined(root):
    home = root.resolve()
    folder = home / 'model'
    sys.path[:0] = [str(home), str(folder)]
    import refined17, explicit_release, text17
    assert Path(refined17.__file__).resolve().parent == home
    assert Path(explicit_release.__file__).resolve().parent == home
    assert Path(text17.__file__).resolve().parent == folder
    editor = refined17.Editor(folder, threads=4, backend='cuda')
    editor.warm()
    editor.semantic.load()
    assert editor.faithful and editor.semantic.provider.device == 'cuda'
    return editor, dict(gpu=editor.semantic.provider.name, **runtime(home))


def report(args, rows, inputs, cache):
    registry = read(args.work / 'text-registry.json')
    blocked = set(registry['train']) | set(registry['dev'])
    for row in rows:
        assert sha256(letters(row['input']).encode()).hexdigest() not in blocked
        row.update(output={'input': row['input']}, ms={})
    metadata = {}
    for v in VERSIONS:
        doc = read(cache(v))
        assert doc['inputs'] == inputs and doc['worker']['gpu']
        metadata[v] = doc['worker']
        for r, output in zip(rows, doc['outputs'], strict=True):
            r['output'][v] = output
    for key, value in runtime(args.root).items():
        assert value == metadata['refined'][key]
    def scores(subset):
        return {v: measure(subset, v) for v in ('input',) + VERSIONS}
    damaged = [r for r in rows if 'interval' in r]
    summary = dict(deleted=scores(damaged),
                   long=scores([r for r in damaged if r['interval'][1]-r['interval'][0]>=4]),
                   intact=scores([r for r in rows if r['group']=='intact']),
                   preserve=scores([r for r in rows if r['group']=='preserve']),
                   controls=scores([r for r in rows if 'interval' not in r]))
    by_width = {n:scores([r for r in damaged if r['group']=='gap'+str(n)]) for n in range(2,9)}
    assert summary['deleted']['input']['restored'] == 0 and len(damaged) == 28
    for label in ('input',) + VERSIONS:
        for key in ('n','characters','edits','exact','restored','better','worse'):
            assert summary['deleted'][label][key] == sum(batch[label][key] for batch in by_width.values())
    save(args.root/'echo-text.json', dict(name=read(args.fixture)['name'], source='authored',
         standalone=True, n=len(rows), fixture=FIXTURE, inputs=inputs, workers=metadata,
         script=digest(HERE), summary=summary, byWidth=by_width))
    for label in summary:
        print(label, {v:(r['restored'],r['exact'],r['cer'],r['damage'],r['worse']) for v,r in summary[label].items()})



if __name__ == '__main__':
    if not __debug__:
        raise RuntimeError('Run with assertions enabled')
    p = argparse.ArgumentParser()
    p.add_argument('work', type=Path)
    p.add_argument('version', choices=VERSIONS + ('report',))
    p.add_argument('root', type=Path)
    p.add_argument('--sayit', type=Path)
    p.add_argument('--fixture', type=Path, default=HERE.with_name('echo-new.json'))
    run(p.parse_args())

