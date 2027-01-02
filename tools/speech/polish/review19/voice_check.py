"""Audit and summarize matched, complete audio. No inference or tuning."""
from collections import Counter
from pathlib import Path
import argparse
import sys
import numpy as np

sys.path.append(str(Path(__file__).resolve().parent))
from gate import NAMES, D, VERSION, checked
from field19 import data, letters, load, digest, fingerprint
from score17 import align, exact_span
from score19 import paired_data, matrix
from heldscore19 import strict, summarize
from clustercheck19 import group_data, draw, SEED, REPEATS
from trialgate19 import once
import earcheck19
from losscheck19 import stats, merge


def identity(w, model, version):
    book = checked(w, model)
    first = load(w/'shipLock19.json')
    proof = load(w/'proof1293.json')
    assert version in (D["base"], VERSION)
    files = book['files'] if version == VERSION else first['files']
    return book, dict(first, files=files), proof


def fresh(w, version, name, book, spec, proof):
    """Match every input, observation, result and label to its frozen digest."""
    assert name in NAMES
    items = data(w, name)
    rows, info = paired_data(w, version, name)
    assert info['model'] == spec['model'] == book['model'] and info['files'] == spec['files']
    assert info['script'] == spec['evaluators']['bench19.py']
    for k in ('n', 'observations', 'audio', 'inputs', 'labels'):
        assert info[k] == book['audio'][name][k]
    assert len(rows) == len(items) == info['n']
    assert fingerprint(items) == book['audio'][name]['manifest']
    prior = proof['inputs']
    older = w/'baseline'/'finaloral19-1.8.json'
    assert digest(older) == prior['audio']['finaloral19']['results']['1.8']['file']
    bases = {'4B':prior['worker'], '1.8':load(older)['model']}
    hashes = {}
    for key, base in bases.items():
        p = w/'baseline'/(name+'-'+key+'.json')
        packet = load(p)
        assert packet['model'] == base
        assert packet['outputs'] == info['predictions'][key]
        code = 'bounded19.py' if key == '4B' else 'baseline19.py'
        assert packet['key']['script'] == spec['evaluators'][code]
        hashes[key] = digest(p)
    assert bases['1.8']['checkpoint'] == prior['previous']
    say = load(w/'baseline'/(name+'-4B.json'))
    limited = {i for i, x in enumerate(say['results']) if x.get('capped')}
    assert sorted(limited) == say['capped']
    for i, r in enumerate(rows):
        if i in limited:
            assert r['input'] == r['output']['4B']
        for obj in (r['audit'], r['plain']):
            assert not any(v for k,v in obj.items() if 'fallback' in k.lower() or
                           k in ('incompleteCheck','staleAudio','mismatch'))
        assert r['input'] == r['output']['Qwen'] and r['expected'] == items[i]['expected']
    return rows, dict(info, baselines=hashes), limited


def group(w, name, rows, limited, rng):
    vec, audit = matrix(rows)
    source = data(w, name)
    if 'session' in source[0]:
        source = [dict(code=z['session']) for z in source]
        unit = 'AliMeeting session'
    else:
        unit = 'WenetSpeech source code without terminal _S number'
    mat, labels = group_data(source, vec)
    labels['unit'] = unit
    arrays = (mat, draw(mat,rng), labels)
    return dict(vector=vec, audit=audit, strict=strict(rows), risk=stats(rows), arrays=arrays,
                limitedRows=limited, limited=len(limited))


def summaries(groups):
    totals = {name:[name] for name in NAMES}
    totals['primary'] = list(D['primary'])
    totals['all'] = list(NAMES)
    out = {}
    for name, subset in totals.items():
        item = summarize(name,subset,groups)
        item['risk'] = merge([groups[k]['risk'] for k in subset])
        out[name] = item
    return out


def ears(w, cases):
    path = w/'review-ears.json'
    plan = load(path)
    assert plan['lock'] == digest(w/'review-lock.json')
    assert digest(path) == '83f6bb4f6f3b01de3e59fd04da7e8f8fbe9d9f3354e9f3ef6b5cddbec4d9b7a8'
    assert digest(w/'review-words.json') == '3ed19f8745f7f5ae6b5694c0649b6c8cfb0ff414a2abb1d4a7f8d530fc3e8ad8'
    assert digest(w/'review-heard.json') == 'b5cf7ecf3cfa3dc4e896eea16032cef243458081308525dfe6cba913740b4c29'
    earcheck19.ORDER = NAMES
    labels = earcheck19.bind(w,plan['items'],path,load(w/'review-words.json'))
    assert labels == load(w/'review-heard.json')
    assert plan['order'] == labels['order']
    tables = {}
    for clip,code in zip(plan['items'],labels['flags'],strict=True):
        name = clip['panel']
        row = cases[name][clip['row']]
        ref = letters(row['expected'])
        a,b = clip['interval']
        audit = row['audit']
        trigger = bool(audit.get('possibleMulti'))
        visible = bool(audit.get('reviewMs') or audit.get('timeMarked'))
        for set_name in [name, 'all', *(['primary'] if name in D['primary'] else [])]:
            panel = tables.setdefault(set_name,{}).setdefault(clip['role'],{})
            for key in ('all','literal','placed','strict'):
                if key != 'all' and not code[key]:
                    continue
                c = panel.setdefault(key, Counter())
                c.update(n=1, trigger=int(trigger), visible=int(visible),
                         manualShown=int(bool(audit.get('manual')) and visible))
                for k, val in row['output'].items():
                    seq = letters(val)
                    loc = align(ref,seq)[1]
                    c[k] += int(exact_span(loc,a,b))
    return dict(groups=tables, manifest=digest(path), notes=digest(w/'review-words.json'),
                bindings=digest(w/'review-heard.json'), assistantOnly=True)


def report(w, root, version):
    book, spec, proof = identity(w,root,version)
    rng = np.random.default_rng(SEED)
    groups, metadata, cases = {}, {}, {}
    for name in NAMES:
        rows, info, limited = fresh(w,version,name,book,spec,proof)
        groups[name] = group(w,name,rows,limited,rng)
        metadata[name], cases[name] = info, rows
        print('verified',name,len(rows),len(limited),flush=True)
    out = dict(version=version, script=digest(Path(__file__)), lock=digest(w/'review-lock.json'),
               files=spec['files'], sources=metadata, panels=summaries(groups), ears=ears(w,cases),
               seed=SEED, repeats=REPEATS, stratifiedByPanel=True)
    return out


if __name__ == '__main__':
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('work',type=Path)
    p.add_argument('root',type=Path)
    p.add_argument('version',choices=[D['base'],VERSION])
    p.add_argument('output',type=Path)
    a = p.parse_args()
    once(a.output,report(a.work,a.root,a.version))
