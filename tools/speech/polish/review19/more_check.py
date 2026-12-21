"""Replay the previous audit as regression and score alternate chunk conditions.

Only the digest for the shipped runtime changes between function calls.
Original locks, evaluators, baselines and input bindings remain read-only.
"""
import argparse
from pathlib import Path
import sys
import numpy as np

sys.path.append(str(Path(__file__).resolve().parent))
from gate import NAMES, D, VERSION
from field19 import load, data, digest, fingerprint
from trialgate19 import once, paired, source, ROOMS, PANELS
from voice_check import identity, summaries, group
import regression19
from clustercheck19 import SEED, group_data, draw
from score19 import matrix
from heldscore19 import strict, summarize
from losscheck19 import stats, merge


def old(a,spec,proof):
    rng = np.random.default_rng(SEED)
    parts, metadata = {}, {}
    for name in PANELS:
        items = source(a.work,name,spec)
        rows, info = paired(a,name,spec,proof)
        base = load(a.work/'baseline'/(name+'-4B.json'))
        limited = {i for i,v in enumerate(base['results']) if v.get('capped')}
        assert len(limited) == proof['inputs']['audio'][name]['limited']
        assert all(rows[j]['input'] == rows[j]['output']['4B'] for j in limited)
        assert len(items) == len(rows)
        parts[name] = group(a.work,name,rows,limited,rng)
        metadata[name] = info
    result = {}
    for name, subset in [(s,[s]) for s in PANELS] + [('wenet',ROOMS),('all',PANELS)]:
        metrics = summarize(name,subset,parts)
        metrics['risk'] = merge([parts[k]['risk'] for k in subset])
        result[name] = metrics
    assert result['all']['metrics']['auto']['n'] == 12561
    return dict(inputs=metadata,panels=result)


def split(a,spec,proof):
    import blocks
    import blockbench19
    p = a.work/'review-partition-inputs.json'
    assert digest(p) == 'ddf075f3c8855146cdbf22e7db2ba08251e071b6627bcfcf33f4da993fd4a736'
    assert blocks.check(a.work) == load(a.work/'review-partition-plan.json')
    frozen = blocks.check(a.work,sealed=True)
    assert frozen == load(p) and frozen['total'] == 2854
    rng = np.random.default_rng(SEED)
    parts, metadata, seen = {}, {}, set()
    for name in NAMES:
        key = 'replay-'+name
        planned = frozen['panels'][key]
        corpus = data(a.work,name)
        rows, facts = blockbench19.paired(a,key)
        predictions = facts['predictors']
        assert {r['panel'] for r in rows} == {name}
        assert predictions['auto']['model'] == spec['model'] and predictions['auto']['files'] == spec['files']
        assert predictions['auto']['backend'] == proof['inputs']['backend']
        assert predictions['1.8']['model'] == proof['inputs']['previous']
        assert all(predictions['4B'][k] == v for k,v in proof['inputs']['worker'].items())
        assert all(predictions[k]['outputs'] == planned[k] for k in ('1.8','4B'))
        assert facts['inputs']['n'] == len(rows) == planned['n'] == blocks.COUNTS[name]
        assert facts['inputs']['texts'] == planned['inputs']
        assert facts['calls'] == planned['calls'] and facts['retries'] == planned['retries']
        manifest = [corpus[r['id']] for r in rows]
        used = {r['sha256'] for r in manifest}
        assert len(used) == len(rows) and used.isdisjoint(seen)
        seen.update(used)
        vec, audit = matrix(rows)
        limited = set(planned['capped'])
        assert all(rows[i]['input'] == rows[i]['output']['4B'] for i in limited)
        meeting = 'session' in manifest[0]
        if meeting:
            manifest = [dict(code=z['session']) for z in manifest]
        mat, labels = group_data(manifest,vec)
        labels['unit'] = 'AliMeeting session' if meeting else 'WenetSpeech source code without terminal _S number'
        parts[name] = dict(vector=vec,audit=audit,strict=strict(rows),risk=stats(rows),
                           arrays=(mat,draw(mat,rng),labels),limitedRows=limited,limited=len(limited))
        metadata[name] = facts
    assert len(seen) == frozen['total']
    return dict(inputs=metadata,panels=summaries(parts),repeatedCondition=True,blockMs=D['fixedBlockSizeMs'],
                minimumMs=D['minimumTailMs'],n=len(seen),audio=fingerprint(sorted(seen)))


def run(a):
    book,spec,proof = identity(a.work,a.root,a.version)
    if a.task == 'blocks':
        doc = split(a,spec,proof)
    elif a.task == 'prior':
        doc = old(a,spec,proof)
    elif a.task == 'history':
        doc = regression19.speech(a,spec,proof)
        assert doc['synthetic'] == regression19.TTS
        doc['synthetic'] = list(doc['synthetic'])
    else:
        import partscore19
        fn = partscore19.partitions if a.task == 'previous-split' else partscore19.continuous
        doc = fn(a,spec,proof)
    return dict(version=a.version,task=a.task,script=digest(Path(__file__)),files=spec['files'],
                lock=digest(a.work/'review-lock.json'),previous=digest(a.work/'shipLock19.json'),
                developmentOnly=a.task!='blocks',**{k:v for k,v in doc.items() if k!='developmentOnly'})


if __name__ == '__main__':
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('work',type=Path)
    p.add_argument('root',type=Path)
    p.add_argument('version',choices=[D['base'],VERSION])
    p.add_argument('task',choices=['prior','blocks','history','previous-split','continuous'])
    p.add_argument('output',type=Path)
    a = p.parse_args()
    once(a.output,run(a))
    print(a.version,a.task,digest(a.output))
