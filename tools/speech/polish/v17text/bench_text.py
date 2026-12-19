"""Same-draft comparison without PCM, timestamps, secondary hypotheses or prompts."""
from argparse import ArgumentParser
from collections import Counter
import hashlib
import json
from pathlib import Path
import random
import re
import sys
import time

HERE = Path(__file__).resolve().parent
BASE = HERE.parent / 'v17'
sys.path[:0] = [str(BASE), str(HERE.parent)]
from bench17 import (PANELS, challenge, collect_control, digest, fingerprint, letters,
                     read, script_identity)
from score17 import gap_intervals, save
from intent17 import cases as intent
from revisionbench17 import cases as revisions, CONFIRM

WRITTEN = ('challenge17', 'challenge16', 'intent17', 'corrections17', 'confirmation17', 'blind', 'guard')
OLD = PANELS
ACTORS = ('4B', '1.7', 'text')
BLIND = '49922e202c4539e572810770e5f23258b564ae8501ae4e2ae7ff69719b44df49'


def unseen(file):
    raw = file.read_bytes().replace(b'\r\n', b'\n')
    assert hashlib.sha256(raw).hexdigest() == BLIND, 'Blind fixture changed'
    fixture = json.loads(raw)
    rows = []
    for tag, lines in fixture.items():
        for line in lines:
            if tag.startswith('gap'):
                a, gap, b = re.split(r'[\[\]]', line)
                assert len(gap) == int(tag[3:]) and re.fullmatch('[一-鿿]+', gap)
                rows.append(dict(group=tag, input=a+b, expected=a+gap+b,
                                 interval=(len(letters(a)), len(letters(a)) + len(gap))))
                rows.append(dict(group='intact', input=a+gap+b, expected=a+gap+b))
            elif tag in ('homophone', 'semantic'):
                x, y = line
                assert letters(x) != letters(y)
                rows.append(dict(group=tag, input=x, expected=y))
                rows.append(dict(group='intact', input=y, expected=y))
            elif tag in ('preserve', 'revision'):
                x, y, must, old = line if tag == 'revision' else (line[0], line[0], line[1], None)
                from intent17 import checks
                assert checks(y, must, old) == (True, True), y
                assert checks(x, must, old) == (True, tag == 'preserve'), x
                rows.append(dict(group=tag, input=x, expected=y, patterns=must, obsolete=old))
            else:
                raise ValueError(tag)
    assert len({letters(r['input']) for r in rows}) == len(rows)
    random.Random(170219).shuffle(rows)
    return rows


def written(panel, fixture):
    if panel == 'blind':
        return unseen(fixture)
    if panel == 'intent17':
        return intent()
    if panel == 'corrections17':
        return revisions(BASE / 'corrections17.json')
    if panel == 'confirmation17':
        return revisions(BASE / 'confirmation17.json', CONFIRM)
    if panel == 'guard':
        from stress import cases
        return [dict(group=tag, input=x, expected=y) for tag, x, y in cases(215007)]
    rows = challenge(panel)
    if panel == 'challenge17':
        positions = gap_intervals()
        for r in rows:
            if r['input'] in positions:
                r['interval'] = positions[r['input']]
    return rows


def batch(work, panel, fixture):
    if panel in WRITTEN:
        rows = written(panel, fixture)
        return {'text': [r['input'] for r in rows]}, rows
    spec = read(work / f'{panel}-asr.json')
    data = spec['drafts']
    meta = read(work / panel / 'manifest.json')
    assert len(data['small']) == len(data['large']) == len(meta) > 0
    assert fingerprint(data) == spec['fingerprint']
    assert fingerprint(sorted(r['sha256'] for r in meta)) == spec['audio']
    return data, meta


def model(args):
    root = args.root.resolve()
    directory = root / 'model'
    sys.path[:0] = [str(directory), str(root)]
    if args.version == '1.7':
        import seventeenth as engine
        import revision17 as spoken
        assert digest(Path(spoken.__file__)) == read(root / 'final-revision.json')['revision']
    else:
        import text17 as engine
        import spoken17 as spoken
    assert Path(engine.__file__).resolve().parent == directory
    assert Path(spoken.__file__).resolve().parent == (root if args.version == '1.7' else directory)
    started = time.perf_counter()
    obj = engine.Editor(directory, threads=4, backend='cuda')
    obj.warm()
    obj.semantic.load()
    obj.analyze('帮我查一下明天的车票。')
    assert obj.semantic.provider.device == 'cuda'
    info = dict(gpu=obj.semantic.provider.name, loadMs=round((time.perf_counter() - started)*1000),
                checkpoint=obj.config['checkpoint'], engine=digest(Path(engine.__file__)),
                revision=digest(Path(spoken.__file__)), scripts=script_identity(directory, args.version))
    return obj, spoken.revise, info


class SameDraft:
    """Reuse a result only if the optional policy asks for the identical faithful call."""
    def __init__(self, obj, draft, answer, stats):
        self.obj, self.draft, self.answer, self.stats = obj, draft, answer, stats

    def analyze(self, text, **kwargs):
        if text == self.draft and kwargs in ({}, {'faithful': True}):
            return self.answer, self.stats.copy()
        return self.obj.analyze(text, **kwargs)

    def __getattr__(self, name):
        return getattr(self.obj, name)


def infer(obj, revise, text):
    start = time.perf_counter()
    result, stats = obj.analyze(text)
    ms = round((time.perf_counter()-start)*1000, 2)
    other, trace = revise(SameDraft(obj, text, result, stats), text)
    for values in (stats, trace):
        if any(v and k.lower().endswith('fallback') for k, v in values.items()):
            raise RuntimeError(f'Fallback in frozen benchmark: {values}')
    return dict(text=result, ms=ms, revision=other), stats, trace


def cache(work, panel, version, speed=False):
    return work / f'{"speed" if speed else "pred"}-text-{panel}-{version}.json'


def run(args):
    if not __debug__:
        raise RuntimeError('Enable checks for controlled evaluation')
    control = args.version == '4B'
    if not control:
        obj, revise, worker = model(args)
    for name in args.panels:
        drafts, _ = batch(args.work, name, args.fixture)
        # Repeated guard fixtures have identical expected field preservation.
        # Other panels are run per row, even when two ASRs agree.
        jobs = {f'{origin}/{i}': x for origin, items in drafts.items() for i, x in enumerate(items)}
        print('start', args.version, name, len(jobs), flush=True)
        unique = {}
        mapping = {k: unique.setdefault(x, k) if name == 'guard' else k for k, x in jobs.items()}
        active = {k: x for k, x in jobs.items() if mapping[k] == k}
        trace, policy = Counter(), Counter()
        if control:
            values, worker = collect_control(args, active)
            for k in active:
                if not active[k].strip():
                    values[k] = dict(text='', ms=None)
        else:
            values = {}
            for i, (key, text) in enumerate(active.items(), 1):
                out, stats, mode = infer(obj, revise, text)
                values[key] = out
                trace.update(stats)
                policy.update(mode)
                if not i % 64:
                    print(name, i, '/', len(active), flush=True)
        result = dict(inputs=fingerprint(drafts), worker=worker, calls=len(active), trace=trace, policy=policy,
                      rows={k: values[v] for k, v in mapping.items()})
        path = cache(args.work, name, args.version, args.speed)
        tmp = path.with_suffix('.pending')
        save(tmp, result)
        tmp.replace(path)
        print('done', args.version, name, flush=True)


if __name__ == '__main__':
    p = ArgumentParser(description=__doc__)
    p.add_argument('work', type=Path)
    p.add_argument('version', choices=ACTORS)
    p.add_argument('root', type=Path)
    p.add_argument('panels', nargs='+')
    p.add_argument('--sayit', type=Path)
    p.add_argument('--fixture', type=Path, default=HERE / 'blind_text.json')
    p.add_argument('--speed', action='store_true', help='Run an additional serial timing pass')
    run(p.parse_args())
