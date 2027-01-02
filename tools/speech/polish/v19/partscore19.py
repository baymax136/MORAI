"""Aggregate split-turn data without counting the same recording twice.

Uses the original utterance order and exact Qwen decodes. No word removed
by a script. A split alters context, so it is a robustness experiment and
cannot estimate the rate of naturally missed words during whole-file ASR.
"""
import argparse
from collections import Counter
from pathlib import Path
import numpy as np
import realblocks19 as split,blockbench19 as blocks,sessionbench19 as long
from field19 import digest,load,fingerprint,data,letters
from trialgate19 import guard,once,parser,source,ROOMS,PANELS
from heldscore19 import summarize,arrays,strict,SEED
from score19 import matrix,aggregate
from attributed19 import check as test


def partitions(a,lock,proof):
    blocks0=proof['inputs']['partition']
    assert split.verify(a.work)==blocks0
    rng=np.random.default_rng(SEED)
    sections={}
    checks={}
    seen=set()
    for parent,key in zip(PANELS,split.SPLITS,strict=True):
        src=source(a.work,parent,lock)
        q=blocks0['panels'][key]
        rows,meta=blocks.paired(a,key)
        ip=meta['predictors']
        assert {r['panel']for r in rows}=={parent}
        assert ip['auto']['model']==lock['model']and ip['auto']['files']==lock['files']
        assert ip['auto']['backend']==proof['inputs']['backend']
        assert ip['1.8']['model']==proof['inputs']['previous']
        assert all(ip['4B'][k]==v for k,v in proof['inputs']['worker'].items())
        assert all(ip[k]['outputs']==q[k] for k in ('1.8','4B'))
        assert meta['inputs']['n']==q['n']==len(rows)and meta['inputs']['texts']==q['inputs']
        assert meta['calls']==q['calls'] and meta['retries']==q['retries']
        manifest=[src[r['id']] for r in rows]
        used={m['sha256']for m in manifest}
        assert len(used)==len(rows) and used.isdisjoint(seen)
        seen.update(used)
        vec,audit=matrix(rows)
        limited=set(q['capped'])
        sections[parent]=dict(vector=vec,audit=audit,strict=strict(rows),arrays=arrays(parent,manifest,vec,rng),
                              limitedRows=limited,limited=len(limited))
        checks[parent]=meta
    assert len(seen)==blocks0['total']==7066
    panels={k:summarize(k,[k],sections)for k in PANELS}
    panels['wenet']=summarize('wenet',ROOMS,sections)
    panels['combined']=summarize('combined',PANELS,sections)
    return dict(inputs=checks,panels=panels,audio=fingerprint(sorted(seen)),n=len(seen),
                blockMs=3200,minimumMs=1400,repeatedCondition=True)


def continuous(a,lock,proof):
    docs=long.paired(a)
    stats=proof['inputs']['long']
    assert docs['1.8']['outputs']==stats['parent'] and docs['4B']['outputs']==stats['stock']
    assert docs['1.9']['model']['model']==lock['model'] and docs['1.9']['model']['runtime']==lock['files']
    clips=data(a.work,long.PANEL)
    assert fingerprint(clips)==lock['corpora']['audio'][long.PANEL]['manifest']
    rows=[]
    counts=Counter()
    for prompt,prev,item,stock in zip(clips,*(docs[k]['rows']for k in ('1.8','1.9','4B')),strict=True):
        x=item['draft']
        out={'Qwen':x,'1.8':prev['out'],'auto':item['out'],'4B':stock['full'],'perSegment4B':stock['split']}
        counts.update(n=1,repeated=int(prompt['repeated']>1),segments=item['stats']['segments'],
                      capsFull=stock['fullCap'],capsSplit=stock['cap'],alerts=len(item['stats'].get('markers',())))
        rows.append(dict(input=x,expected=prompt['expected'],audit={},output=out))
    assert counts['n']==255
    return dict(inputs={k:z['outputs'] for k,z in docs.items()},n=len(rows),counts=counts,
                strict=strict(rows)['byOutput'],metrics=aggregate(matrix(rows)[0]))


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Assertions required')
    q=argparse.ArgumentParser()
    parser(q)
    q.add_argument('suite',choices=['split','continuous'])
    a=q.parse_args()
    test()
    lock,proof=guard(a)
    report=(partitions if a.suite=='split'else continuous)(a,lock,proof)
    once(a.output,dict(lock=digest(a.lock),method=digest(Path(__file__)),suite=a.suite,**report))
    print('verified',a.suite,report['n'])

