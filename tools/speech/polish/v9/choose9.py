"""Choose the generator on historical regressions and the development split only."""
import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
from contrast import key
from ninth import Editor, digest
from eighth import Editor as Previous
from interrupt6 import load
from judge import letters
from stress import cases, LOCK
from validation import distance


def evaluate(model,previous,work):
    editor=Editor(model,threads=3)
    report=dict(checkpoint=editor.config['checkpoint'],suites={},routing=Counter(),
                source={x.name:digest(x) for x in Path(__file__).parent.glob('*.py') if x.name in ('ninth.py','decision.py','seams.py','acoustic.py')})
    old=Previous(previous/'model',threads=3)
    for name in ('text','voice'):
        history=json.loads((previous/(name+'.json')).read_text('utf8'))
        if old.config['checkpoint']!=history['model']:
            raise ValueError('Wrong baseline')
        for r in history['rows']:
            s=report['suites'].setdefault(r['suite'],Counter())
            v,counts=editor.analyze(r['input'])
            report['routing'].update(counts)
            hit=key(v)==key(r['expected'])
            baseline=key(old.polish(r['input']))==key(r['expected'])
            s.update(n=1,baseline=int(baseline),exact=int(hit),new=int(hit and not baseline),
                     regression=int(not hit and baseline),damage=int(r['exact']['asr'] and not hit),
                     edits=distance(key(v),key(r['expected'])))
    # The 0.8 ASCEND panel is a development set for 0.9. Re-run the same
    # input with both engines. It is disjoint by clip ID from the final benchmark.
    folder=work/'natural'
    pairs=json.loads((folder/'manifest.json').read_text('utf8'))
    asr=json.loads((folder/'asr.json').read_text('utf8'))
    for p,rec in zip(pairs,asr,strict=True):
        assert rec['code']==p['code'] and rec['sha256']==p['sha256']
        for name,x in [('dialogue',p['original']),('recognized',rec['segments'][0]['text'])]:
            s=report['suites'].setdefault(name,Counter())
            y=letters(p['expected'])
            kwargs={}
            if name=='recognized':
                kwargs=dict(segments=rec['segments'],pcm=(folder/(p['code']+'.pcm')).read_bytes())
            v,counts=editor.analyze(x,**kwargs)
            report['routing'].update(counts)
            hit=letters(v)==y
            baseline=letters(old.polish(x,**kwargs))==y
            s.update(n=1,baseline=int(baseline),exact=int(hit),new=int(hit and not baseline),
                     regression=int(not hit and baseline),damage=int(letters(x)==y and not hit),
                     edits=distance(letters(v),y))
    dev=report['dev']=Counter()
    for i,(x,y) in enumerate(load(work,'dev')):
        raw=(work/'break-dev'/f'{i}.pcm').read_bytes()
        segments=[dict(text=x,start=0,end=len(raw)/32)]
        u=old.polish(x,segments=segments,pcm=raw)
        v,counts=editor.analyze(x,segments=segments,pcm=raw)
        dev.update(n=1,raw=distance(letters(x),letters(y)),baseline=distance(letters(u),letters(y)),
                   edits=distance(letters(v),letters(y)),exact=int(letters(v)==letters(y)))
    if report['routing']['fallback']:
        raise ValueError('Failed generation')
    return report


def stress(model):
    editor=Editor(model,threads=3)
    sample=list(cases(215007))
    stats=dict(distinct=len({x for _,x,_ in sample}),n=len(sample),
               casesSHA256=hashlib.sha256(json.dumps(sample,ensure_ascii=False).encode()).hexdigest(),suites={})
    cache={}
    for tag,x,y in sample:
        if x not in cache:
            value,trace=editor.analyze(x)
            if trace.get('fallback'):
                raise RuntimeError('Generator failed')
            cache[x]=value
        v=cache[x]
        stats['suites'].setdefault(tag,Counter()).update(n=1,preserved=int(LOCK.findall(x)==LOCK.findall(v)),
              exact=int(v==y if tag=='literal' else key(v)==key(y)))
    return stats


if __name__=='__main__':
    p=argparse.ArgumentParser()
    for name in ('model','previous','work','output'):
        p.add_argument(name,type=Path)
    p.add_argument('--stress',action='store_true')
    a=p.parse_args()
    stats=stress(a.model) if a.stress else evaluate(a.model,a.previous,a.work)
    print(stats)
    a.output.write_text(json.dumps(stats,indent=2),'utf8')
