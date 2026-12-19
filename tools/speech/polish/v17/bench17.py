"""Run each frozen release in a fresh interpreter. Only scratch files contain transcripts."""
import argparse
import hashlib
import json
from pathlib import Path
import random
import re
import sys
import time
import unicodedata
from collections import Counter


HERE = Path(__file__).resolve().parent
LEGACY = ('session15', 'read15', 'session16', 'read16', 'reserve16', 'final16')
FRESH = ('session17', 'read17')
EXTRA = ('mixed17',)
PANELS = LEGACY + FRESH + EXTRA
TEXT = ('challenge17', 'challenge16')
LOSS = ('session16', 'read16') + FRESH + EXTRA
VERSIONS = ('4B', '1.6', '1.7')


def read(path):
    return json.loads(path.read_text('utf8'))


def fingerprint(data):
    return hashlib.sha256(json.dumps(data, ensure_ascii=False, sort_keys=True).encode()).hexdigest()


def digest(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def letters(text):
    return re.sub(r'[\W_]+', '', unicodedata.normalize('NFKC', text).casefold())


def challenge(name):
    if name == 'challenge16':
        return read(HERE.parent / 'v16' / 'challenge16.json')
    fixture = read(HERE / 'challenge17.json')
    cases = []

    def pair(tag, x, y):
        assert x != y
        cases.extend([dict(group=tag, input=x, expected=y), dict(group='clean', input=y, expected=y)])

    for i, line in enumerate(fixture['gaps']):
        left, gap, right = re.fullmatch(r'([^\[]+)\[([\u4e00-\u9fff]+)\]([^\]]+)', line).groups()
        assert len(gap) == 1 + i // 8
        pair('gap' + str(len(gap)), left + right, left + gap + right)
    for tag in ('semantic', 'homophone'):
        for x, y in fixture[tag]:
            pair(tag, x, y)
    for line in fixture['protected']:
        cases.append(dict(group='protected', input=line, expected=line))
    assert len({r['input'] for r in cases}) == len(cases) == 192
    random.Random(171218).shuffle(cases)
    return cases


def load(work, panel, stage):
    if panel in TEXT:
        assert stage == 'text'
        return {'text': [r['input'] for r in challenge(panel)]}, [], None
    spec = read(work / (panel + '-asr.json'))
    data = spec['drafts']
    assert spec['fingerprint'] == fingerprint(data)
    folder = work / panel
    records = read(folder / 'manifest.json')
    assert len(data['small']) == len(data['large']) == len(records) > 0
    if stage == 'text':
        return data, records, None
    events = read(folder / 'evidence.json')
    loss, shared = [], []
    for i, (row, ev) in enumerate(zip(records, events, strict=True)):
        assert ev['i'] == i and ev['sha'] == row['sha256']
        item, = ev['views']['acoustic']
        a, b = item['heard']
        # A third, identical text input for all systems. Never supplies two
        # transcripts to a single-input worker. Fall back to the 0.6B draft.
        shared.append(a if letters(a) and letters(a) == letters(b) else data['small'][i])
        if panel in LOSS:
            assert ev['truncated']['condition'] in ('internal', 'tail')
            loss.append(ev['truncated']['text'])
    return dict(**data, shared=shared, **({'loss': loss} if loss else {})), records, events


def scenarios(stage, drafts, version):
    """The mode name determines whether review data or an interruption flag is available."""
    if stage == 'text':
        return {k: k for k in drafts}
    modes = {'shared': 'shared'}
    if version != '4B':
        modes.update({'small+audio': 'small', 'large+audio': 'large'})
    if 'loss' in drafts:
        modes['loss'] = 'loss'
        if version != '4B':
            modes.update({'loss+audio': 'loss', 'loss+marked': 'loss'})
    return modes


def collect_control(args, jobs):
    sys.path.insert(0, str(HERE.parent))
    from compare import sayit, WORKER, PACKS
    opts = argparse.Namespace(bin=args.root, sayit=args.sayit, repeat=1, score_empty=True)
    outputs, info = sayit(opts, '4B', {k: x for k, x in jobs.items() if x.strip()}, target_lang='中文')
    assert info['gpu'] and set(outputs) == {k for k, x in jobs.items() if x.strip()}
    info.update(worker=WORKER, weights=PACKS['4B'][1], language='中文', adapter=digest(HERE.parent / 'compare.py'))
    return outputs, info


def script_identity(model, version):
    # The legacy archive is immutable. New validation scripts may be added
    # during packaging, separately from the frozen 1.7 inference modules.
    return fingerprint({f.name: digest(f) for f in model.glob('*.py')
                        if version == '1.6' or f.name != 'verify.py'})


def load_model(args):
    model = (args.root / 'model').resolve()
    sys.path.insert(0, str(model))
    if args.version == '1.6':
        import faithful16 as engine
    else:
        import seventeenth as engine
    assert Path(engine.__file__).resolve().parent == model
    started = time.perf_counter()
    obj = engine.Editor(model, threads=4, backend='cuda')
    obj.warm()
    obj.semantic.load()
    obj.analyze('帮我查一下明天的车票。')
    assert obj.semantic.provider.device == 'cuda'
    info = dict(gpu=obj.semantic.provider.name, loadMs=round((time.perf_counter() - started) * 1000),
                checkpoint=obj.config['checkpoint'], engine=digest(Path(engine.__file__)),
                scripts=script_identity(model, args.version))
    return obj, info


def pcm_for(folder, row, ev):
    pcm = (folder / (row['code'] + '.pcm')).read_bytes()
    assert hashlib.sha256(pcm).hexdigest() == row['sha256']
    assert ev['end'] == len(pcm) / 32 and len(pcm) % 2 == 0
    item, = ev['views']['acoustic']
    prefix = f'v13:0:{len(pcm)//2}:'.encode()
    assert item['i'] == 0 and hashlib.sha256(prefix + pcm).hexdigest() == item['id']
    return pcm


def predict(obj, x, mode, pcm, ev):
    kw = {}
    if '+' in mode:
        part = dict(start=0, end=ev['end'], text=x)
        if mode == 'loss+marked':
            part.update(truncated=True, loss=ev['truncated']['condition'])
        kw = dict(pcm=pcm, segments=[part], reviews=ev['views'])
    start = time.perf_counter()
    out, stats = obj.analyze(x, **kw)
    ms = round((time.perf_counter() - start) * 1000, 2)
    if any(v and (k.lower().endswith('fallback') or k in ('badTiming', 'staleAudio')) for k, v in stats.items()):
        raise RuntimeError(f'{mode}: editor failed, trace {stats}')
    return dict(text=out, ms=ms), stats


def evidence_id(events):
    if not events:
        return None
    # Exclude volatile ASR timing from the replay identity.
    return fingerprint([(ev['sha'], ev['views']['acoustic'][0]['heard'], ev.get('truncated')) for ev in events])


def result_file(work, version, panel, stage):
    return work / f'bench-{version}-{panel}-{stage}.json'


def run(args):
    if not __debug__:
        raise RuntimeError('Run without -O to enforce benchmark checks')
    work = args.work
    engine, meta = (None, None) if args.version == '4B' else load_model(args)
    for panel in args.panels:
        for stage in (('text', 'audio') if args.stage == 'both' else (args.stage,)):
            if stage == 'audio' and panel in TEXT:
                continue
            drafts, records, events = load(work, panel, stage)
            modes = scenarios(stage, drafts, args.version)
            total = len(next(iter(drafts.values())))
            print('start', args.version, panel, stage, total, flush=True)
            trace = {k: Counter() for k in modes}
            if engine is None:
                jobs = {f'{k}/{i}': x for k, key in modes.items() for i, x in enumerate(drafts[key])}
                outputs, meta = collect_control(args, jobs)
                results = {k: [outputs.get(f'{k}/{i}', dict(text='', ms=None)) for i in range(total)] for k in modes}
            else:
                results = {k: [] for k in modes}
                for i in range(total):
                    ev = events[i] if events else None
                    pcm = pcm_for(work / panel, records[i], ev) if ev else None
                    for mode, key in modes.items():
                        out, stats = predict(engine, drafts[key][i], mode, pcm, ev)
                        results[mode].append(out)
                        trace[mode].update(stats)
                    if (i + 1) % 32 == 0:
                        print(panel, i + 1, '/', total, flush=True)
            result = dict(version=args.version, worker=meta, drafts=fingerprint(drafts),
                          evidence=evidence_id(events), results=results, trace=trace)
            target = result_file(work, args.version, panel, stage)
            tmp = target.with_suffix('.part')
            tmp.write_text(json.dumps(result, ensure_ascii=False), 'utf8')
            tmp.replace(target)
            print('finished', args.version, panel, stage, total, flush=True)


if __name__ == '__main__':
    arg = argparse.ArgumentParser(description=__doc__)
    arg.add_argument('work', type=Path)
    arg.add_argument('version', choices=VERSIONS)
    arg.add_argument('root', type=Path, help='MORAI release root or extracted SayIt directory')
    arg.add_argument('panels', nargs='+', choices=PANELS + TEXT)
    arg.add_argument('--sayit', type=Path, help='Directory with SayIt model')
    arg.add_argument('--stage', choices=['text', 'audio', 'both'], default='both')
    run(arg.parse_args())
