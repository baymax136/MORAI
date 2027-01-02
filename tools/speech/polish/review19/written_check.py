"""Aggregate only, with the same comparison code and two locked candidates."""
import argparse
from contextlib import nullcontext
from pathlib import Path
import sys

sys.path.append(str(Path(__file__).resolve().parent))
from gate import D, VERSION, checked
import written_pair
from compare_written19 import outputs, tables
from field19 import digest, fingerprint, load
from trialgate19 import once

TASKS = 'blind18 blind19 breaks19 confirm18 confirm19 converse19 dialogue echo finaltext19 layers19 renew19 transfer'.split()


def measure(a):
    work = a.work
    book = checked(work, a.model)
    old = load(work/'shipLock19.json')
    identity = load(work/'proof1293.json')['inputs']
    assert written_pair.inventory(work, a.parent) == load(work/'written'/'safetytest19.lock.json')
    out = {}
    for name in [written_pair.NAME, 'finaltext19', *(n for n in TASKS if n != 'finaltext19')]:
        result = {}
        for run, spec in [(D['base'], old), (VERSION, book)]:
            a.version = run
            with written_pair.panel() if name == written_pair.NAME else nullcontext():
                rows, meta = outputs(a, name)
            assert meta['1.9']['info']['scripts'] == spec['files']
            assert meta['1.9']['info']['checkpoint'] == spec['model']
            assert meta['4B']['info'] == identity['worker']
            assert meta['1.8']['info']['checkpoint'] == identity['previous']
            if name == written_pair.NAME:
                assert meta['content'] == book['written']
            if name == 'finaltext19':
                assert meta['content'] == old['corpora']['authored']['content']
            for k in ('1.8','4B','1.9'):
                mode = run if k == '1.9' else 'previous'
                data = load(work/'written'/mode/(name+'-'+k+'.json'))
                assert len(data['results']) == len(rows)
            print(run, name, len(rows), flush=True)
            result[run] = dict(proof=meta, metrics=tables(rows))
        for k in ('content','inputs','1.8','4B'):
            assert result[VERSION]['proof'][k] == result[D['base']]['proof'][k]
        out[name] = result
    return dict(rule=digest(Path(__file__)), seal=digest(work/'review-lock.json'), panels=out)


if __name__ == '__main__':
    p = argparse.ArgumentParser(description=__doc__)
    for key in ('work','parent','model','output'):
        p.add_argument(key, type=Path)
    a = p.parse_args()
    once(a.output, measure(a))
