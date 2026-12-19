"""Replay an affected 4B panel after the stock comparison hits its token cap.

Do not lengthen its budget, cut samples, or silently discard an error. Isolate
the failing call with the same adapter, then preserve the ASR draft for that
row only. The standard adapter already scores empty results (score_empty).
"""
import argparse
from pathlib import Path
from bench17 import collect_control, fingerprint, digest
from corpus18 import exclusive
from field19 import load, save
from record19 import load_run


def run_batch(args, info, jobs):
    try:
        outputs, meta = collect_control(args, jobs)
    except ValueError as exc:
        if str(exc) != 'Truncated or empty response':
            raise
    else:
        meta.pop('loadMs', None)
        assert meta == info
        return {k: dict(text=out['text'], ms=out['ms']) for k, out in outputs.items()}
    # Do not keep the exception traceback or the worker alive on recursion.
    if len(jobs) == 1:
        k, s = next(iter(jobs.items()))
        return {k: dict(text=s, ms=None, capped=True)}
    items = list(jobs.items())
    mid = len(items) // 2
    return {**run_batch(args, info, dict(items[:mid])),
            **run_batch(args, info, dict(items[mid:]))}


def process(args):
    info = load(args.parent / 'corpus18.json')['sayit']
    for name in args.panels:
        packet = load_run(args.work, name, 'whole')
        heard = [z['heard'] for z in packet['rows']]
        strings = [r[0] for r in heard]
        path = args.work / 'baseline' / (name + '-4B.json')
        key = dict(audio=packet['source'], observations=fingerprint(heard),
                   inputs=fingerprint(strings), script=digest(Path(__file__)), version='4B')
        if path.is_file():
            obj = load(path)
            assert obj['key'] == key and obj['model'] == info
            assert fingerprint([z['text'] for z in obj['results']]) == obj['outputs']
            continue
        results = []
        with exclusive(args.work):
            for i in range(0, len(strings), 384):
                group = {str(j): x for j, x in enumerate(strings[i:i + 384], i)}
                jobs = {k: x for k, x in group.items() if x.strip()}
                outputs = run_batch(args, info, jobs) if jobs else {}
                for k, x in group.items():
                    results.append(outputs[k] if x.strip() else dict(text='', ms=0))
                print('4B', name, len(results), flush=True)
        assert len(results) == len(strings)
        capped = [i for i, z in enumerate(results) if z.get('capped')]
        assert all(results[i]['text'] == strings[i] for i in capped)
        save(path, dict(key=key, model=info, results=results, capped=capped,
                        outputs=fingerprint([z['text'] for z in results])))
        print(name, 'capped', len(capped), flush=True)


if __name__ == '__main__':
    assert __debug__
    p = argparse.ArgumentParser()
    for name in ('work', 'parent', 'root', 'sayit'):
        p.add_argument(name, type=Path)
    p.add_argument('panels', nargs='+')
    process(p.parse_args())

