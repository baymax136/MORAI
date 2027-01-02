"""Audit and summarize matched, complete audio. No inference or tuning."""
from collections import Counter
from pathlib import Path
import argparse
import sys
import numpy as np

sys.path.append(str(Path(__file__).resolve().parent))
from seal_release import NAMES, D, VERSION, checked
import numerals
from field19 import data, letters, load, digest, fingerprint
from score17 import align, exact_span
from score19 import paired_data
from heldscore19 import summarize
from clustercheck19 import SEED,REPEATS
from trialgate19 import once
import earcheck19
from losscheck19 import merge
from voice_check import group
from intents import verify, outcome
from turn_check import compare
from trialgate19 import revisions


def identity(w,model,version):
    release=checked(w,model)
    assert version in (D["base"],VERSION)
    spec=load(w/'shipLock19.json')
    actual=release if version==VERSION else load(w/'quality-lock.json')
    spec['files']=actual['files']
    spec['model']=actual['model']
    return release,spec,load(w/'proof1293.json')


def fresh(w, version, name, book, spec, proof):
    """Match every input, observation, result and label to its frozen digest."""
    assert name in NAMES
    items = data(w, name)
    rows, info = paired_data(w, version, name)
    assert info['model'] == spec['model'] and info['files'] == spec['files']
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


def summaries(groups):
    totals = {name:[name] for name in NAMES}
    totals['primary'] = list(D['primary'])
    totals['initial'] = [*D['primary'],D['diagnostic']]
    totals['supplement'] = list(D['supplement'])
    totals['all'] = list(NAMES)
    out = {}
    for name, subset in totals.items():
        item = summarize(name,subset,groups)
        item['risk'] = merge([groups[k]['risk'] for k in subset])
        diagnostic=Counter()
        for k in subset:diagnostic.update(groups[k]['notation'])
        item['notation']=dict(diagnostic)
        out[name] = item
    return out


def ears(w, cases):
    path = w/'advance-ears.json'
    plan = load(path)
    assert plan['lock'] == digest(w/'advance-lock.json')
    earcheck19.ORDER = NAMES
    labels = earcheck19.bind(w,plan['items'],path,load(w/'advance-words.json'))
    assert labels == load(w/'advance-heard.json')
    assert plan['order'] == labels['order']
    tables = {}
    for clip,code in zip(plan['items'],labels['flags'],strict=True):
        name = clip['panel']
        row = cases[name][clip['row']]
        ref = letters(row['expected'])
        a,b = clip['interval']
        audit = row['audit']
        notation=numerals.overlaps(numerals.segments(row['expected'],row['input']),a,b)
        trigger = bool(audit.get('possibleMulti'))
        visible = bool(audit.get('reviewMs') or audit.get('timeMarked'))
        for set_name in [name, 'all', 'supplement' if name in D['supplement'] else 'initial', *(['primary'] if name in D['primary'] else [])]:
            panel = tables.setdefault(set_name,{}).setdefault(clip['role'],{})
            for key in ('all','literal','placed','strict','strictNonNumeric'):
                if key=='strictNonNumeric':
                    if not code['strict'] or notation:continue
                elif key != 'all' and not code[key]:
                    continue
                c = panel.setdefault(key, Counter())
                c.update(n=1, trigger=int(trigger), visible=int(visible),
                         manualShown=int(bool(audit.get('manual')) and visible))
                for k, val in row['output'].items():
                    seq = letters(val)
                    loc = align(ref,seq)[1]
                    c[k] += int(exact_span(loc,a,b))
    return dict(groups=tables, manifest=digest(path), notes=digest(w/'advance-words.json'),
                bindings=digest(w/'advance-heard.json'), assistantOnly=True)


def report(a):
    w=a.work
    a.proof=w/'proof1293.json'
    numerals.verify()
    book,spec,proof=identity(w,a.root,a.version)
    keys=verify(w,book,a.labels)
    rng=np.random.default_rng(SEED)
    groups,metadata,cases={},{},{}
    turns={}
    for name in NAMES:
        rows,info,limited=fresh(w,a.version,name,book,spec,proof)
        groups[name]=group(w,name,rows,limited,rng)
        groups[name]['notation']=numerals.report(rows)
        metadata[name],cases[name]=info,rows
        if name==D['diagnostic']:
            vals,packets=revisions(a,name,info,spec)
            turns=compare(rows,data(w,name),keys,outcome,vals)
            turns['stages']=fingerprint(packets)
        print('checked',name,len(rows),len(limited),flush=True)
    return dict(version=a.version,script=digest(Path(__file__)),lock=digest(w/'advance-lock.json'),
                files=spec['files'],sources=metadata,panels=summaries(groups),ears=ears(w,cases),
                labels=a.labels,turns=turns,seed=SEED,repeats=REPEATS,stratifiedByPanel=True)


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('work',type=Path)
    p.add_argument('root',type=Path)
    p.add_argument('labels')
    p.add_argument('version',choices=[D['base'],VERSION])
    p.add_argument('output',type=Path)
    a=p.parse_args()
    once(a.output,report(a))
