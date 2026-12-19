"""Post-freeze synthetic gaps in fresh speech references, not ASR errors.

From the repository, run after corpus_text.py prepare and training:
python stress_text.py WORK RELEASE_17 RELEASE_TEXT SAYIT_BIN SAYIT_MODELS
No edits or editor predictions enter sample selection. This script exports
only aggregate counts, fingerprints and model provenance.
"""
from argparse import Namespace
from collections import Counter
from hashlib import sha256
from pathlib import Path
import gzip
import json
import random
import re
import subprocess
import sys

HERE = Path(__file__).resolve()
sys.path.insert(0, str(HERE.parent))
from bench_text import collect_control, digest, fingerprint, letters, model, read, save
from score17 import align, exact_span, measure

SEED = 171221
SOURCES = {'session18': 2, 'read18': 2, 'aishell18': 6}
WIDTHS = list(range(2, 9))
NUMERAL = re.compile('[〇零一二三四五六七八九十百千万亿两]')
HAN = re.compile('[一-鿿]+')


def cases(work, old):
    rng = random.Random(SEED)
    lexicon = old / 'model/readings.gz'
    words = json.loads(gzip.decompress(lexicon.read_bytes()))['words']
    panels = read(work / 'panels-text.json')
    registry = read(work / 'text-registry.json')
    blocked = set(registry['train']) | set(registry['dev'])
    pool = {}
    for name in SOURCES:
        rows = read(work / name / 'manifest.json')
        pool[name] = [r['expected'] for r in rows]
        assert fingerprint(pool[name]) == panels[name]['references']
    assert sum(map(len, pool.values())) == 208
    seen = {letters(x) for group in pool.values() for x in group}
    used, result = set(), []
    def cut(t, p):
        return any(t[a:b] in words for a in range(max(0,p-3),p)
                   for b in range(p+1, min(len(t),a+4)+1))

    # Sample utterances uniformly without replacement within each stratum.
    # Prefer a gap splitting a known word on one or both sides within that
    # utterance. The same old lexicon is used for all three systems.
    for width in reversed(WIDTHS):
        for name, count in SOURCES.items():
            candidates = list(pool[name])
            rng.shuffle(candidates)
            for target in candidates:
                ref = letters(target)
                if ref in used or sha256(ref.encode()).hexdigest() in blocked:
                    continue
                options = []
                for i in range(2, len(target)-width-1):
                    j = i + width
                    if not HAN.fullmatch(target[i-2:j+2]) or NUMERAL.search(target[i:j]):
                        continue
                    text = target[:i] + target[j:]
                    src = letters(text)
                    if src in seen or sha256(src.encode()).hexdigest() in blocked:
                        continue
                    a = len(letters(target[:i]))
                    if ref[:a]+ref[a+width:] != src:
                        continue
                    # Do not count a pre-existing repetition as a restored gap.
                    if exact_span(align(ref, src)[1], a, a+width):
                        continue
                    options.append((int(cut(target, i))+int(cut(target, j)), rng.random(), text, a))
                if not options:
                    continue
                support, _, draft, pos = max(options)
                seen.add(letters(draft))
                used.add(ref)
                common = dict(expected=target, width=width, source=name, support=support)
                result.append(dict(common, input=draft, group='gap'+str(width), interval=(pos,pos+width)))
                result.append(dict(common, input=target, group='intact'))
                count -= 1
                if not count:
                    break
            assert not count, (name, width)
    rng.shuffle(result)
    assert len({letters(r['input']) for r in result}) == len(result) == 140
    return result, dict(seed=SEED, perWidth=SOURCES, fixture=fingerprint(result), lexicon=digest(lexicon),
                        registry=digest(work/'text-registry.json'),
                        sourceReferences={name: panels[name]['references'] for name in SOURCES},
                        splitEdges=Counter(r['support'] for r in result if r['group'] != 'intact'))


def worker(version, root, sayit):
    # No labels, order keys, side information, audio or reference text.
    args = Namespace(version=version, root=Path(root), sayit=Path(sayit))
    drafts = json.load(sys.stdin.buffer)
    if version == '4B':
        results, meta = collect_control(args, {str(i): t for i, t in enumerate(drafts)})
        outputs = [results[str(i)]['text'] for i in range(len(drafts))]
    else:
        editor, _, meta = model(args)
        assert editor.faithful
        outputs = []
        for draft in drafts:
            text, stats = editor.analyze(draft)
            if any(n and key.lower().endswith('fallback') for key, n in stats.items()):
                raise RuntimeError('Editor fallback')
            outputs.append(text)
    json.dump(dict(inputs=fingerprint(drafts), outputs=outputs, worker=meta), sys.stdout)


def run(work, old, new, binpath, sayit):
    rows, info = cases(work, old)
    drafts = [r['input'] for r in rows]
    print('frozen', info, flush=True)
    actors = {'1.7': old, 'text': new, '4B': binpath}
    metadata = {}
    for r in rows:
        r.update(output={'input': r['input']}, ms={})
    runner = ("import sys,runpy;sys.path[:0]="+repr(sys.path)
              +";sys.argv=sys.argv[1:];runpy.run_path(sys.argv[0],run_name='__main__')")
    for actor, folder in actors.items():
        cmd = [sys.executable, '-B', '-X', 'utf8', '-c', runner, str(HERE),
               'worker', actor, str(folder), str(sayit)]
        result = subprocess.run(cmd, input=json.dumps(drafts).encode(), stdout=subprocess.PIPE, check=True)
        doc = json.loads(result.stdout)
        assert doc['inputs'] == fingerprint(drafts)
        metadata[actor] = doc['worker']
        for r, out in zip(rows, doc['outputs'], strict=True):
            r['output'][actor] = out
        print('finished', actor, flush=True)

    def summarize(part):
        groups = {kind: [r for r in part if (r['group']=='intact') == (kind=='intact')]
                  for kind in ('deleted', 'intact')}
        return {kind: {v: measure(items, v) for v in ['input', *actors]} for kind, items in groups.items()}

    data = dict(selection=info, inputs=fingerprint(drafts), workers=metadata, script=digest(HERE),
                all=summarize(rows),
                byWidth={n: summarize([r for r in rows if r['width']==n]) for n in WIDTHS},
                bySource={k: summarize([r for r in rows if r['source']==k]) for k in SOURCES})
    assert data['all']['deleted']['input']['restored'] == 0
    save(new/'stress-text.json', data)
    print(data['all'], flush=True)


if __name__ == '__main__':
    if not __debug__:
        raise RuntimeError('Enable digest checks')
    if sys.argv[1] == 'worker':
        worker(*sys.argv[2:])
    else:
        run(*map(Path, sys.argv[1:]))

