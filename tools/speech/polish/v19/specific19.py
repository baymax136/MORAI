"""Intervals chosen before decoding. Evaluate on original speech, never on a pasted word.

A transcript match concerns only the marked term or short utterance.
It must not be misreported as an exact sentence. An already intact
span is an opportunity for damage, never a recovery.
"""
from collections import Counter,defaultdict
from pathlib import Path
import re,sys
from score17 import align,exact_span,omissions
from score19 import paired_data,tabulate,matrix
from field19 import digest,letters,data,load,save,fingerprint
from nearby19 import PANEL,AMOUNT


def count(rows,cases):
    groups=defaultdict(lambda:defaultdict(Counter))
    for row,z in zip(rows,cases,strict=True):
        ref=letters(z['expected'])
        begin=z['offset']
        stop=begin+len(z['target'])
        part=z['turns'][z['partIndex']]
        assert ref[begin:stop]==z['target']
        if z['kind']=='again':
            assert z['target'] in ref[:begin-4]
        elif z['kind']=='quiet':
            assert letters(part['text'])==z['target']
        else:
            raise ValueError('Unknown group')
        cost,before,_=align(ref,letters(row['input']))
        exact=exact_span(before,begin,stop)
        missing=any(min(b,stop)-max(a,begin)>=2 for a,b in omissions(before))
        for label,value in row['output'].items():
            err,after,_=align(ref,letters(value))
            same=exact_span(after,begin,stop)
            marker=row['audit'].get('reviewMs') if label=='auto' else None
            localized=bool(marker and part['lo']<=sum(marker)/2<=part['hi'])
            for key in (z['kind'],'all'):
                groups[key][label].update(n=1,targetCorrect=int(same),
                    initiallyWrong=int(not exact),multiMissing=int(missing),
                    fixed=int(not exact and same),lostTarget=int(exact and not same),
                    fixedMulti=int(missing and same),worse=int(err>cost),better=int(err<cost),
                    damaged=int(not cost and err>0))
                if label=='auto':
                    groups[key][label].update(marked=int(bool(marker)),centerInTurn=int(localized),
                        centerInMissingTurn=int(localized and missing))
    return groups


def score(work,version,panels):
    result={}
    meetings=set()
    for name in panels:
        doc=load(work/name/'summary.json')
        cases=data(work,name)
        assert fingerprint(cases)==doc['manifest']
        assert doc['selector']==digest(Path(__file__).with_name('nearby19.py'))
        assert len(cases)==sum(AMOUNT[PANEL.index(name)])
        assert not meetings.intersection(z['session'] for z in cases)
        meetings.update(z['session'] for z in cases)
        rows,proof=paired_data(work,version,name)
        targets=count(rows,cases)
        for key in ('again','quiet'):
            print(name,key,{k:tuple(v[j] for j in ('n','initiallyWrong','multiMissing','fixed','fixedMulti','lostTarget')) for k,v in targets[key].items()})
        facts={}
        for tag in ('all','again','quiet'):
            panel=[row for row,z in zip(rows,cases,strict=True) if tag=='all' or z['kind']==tag]
            facts[tag]=tabulate(name+'-'+tag,*matrix(panel))
        result[name]=dict(proof=proof,sampling=doc,targets=targets,whole=facts)
    return dict(method='Exact marked transcript span, quiet or recurring. Center in turn is less precise than a word alignment.',
                panels=result,script=digest(Path(__file__)))


if __name__=='__main__':
    assert __debug__
    w=Path(sys.argv[1])
    result=score(w,sys.argv[2],sys.argv[4:] or PANEL)
    save(Path(sys.argv[3]),result)
