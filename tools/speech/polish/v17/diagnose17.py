"""What evidence was available for natural deletions? No text leaves the lab."""
from collections import Counter
from pathlib import Path
import re
import sys

from bench17 import LEGACY,FRESH,digest,load,letters,read
from score17 import align,evaluated,exact_span,neutral,omissions,save


def run(work,out):
    if not __debug__:
        raise RuntimeError('Assertions must be enabled')
    scores=read(out/'scores17.json')
    data={}
    workers={}
    for panel in LEGACY+FRESH:
        items,spec=evaluated(work,panel,workers)
        assert all(scores['inputs'][panel][k]==spec[k] for k in ('inputs','evidence','references','audio'))
        _,_,events=load(work,panel,'audio')
        for stage,alt in [('large','small'),('small','large')]:
            for mode,normalize in [('raw',letters),('normalized',neutral)]:
                count=data.setdefault(stage,{}).setdefault(mode,Counter())
                for row,other,event in zip(items[stage],items[alt],events,strict=True):
                    ref=normalize(row['expected'])
                    x=normalize(row['input'])
                    pairs=[other['input'],*event['views']['acoustic'][0]['heard']]
                    tracks=[align(ref,normalize(t))[1] for t in pairs]
                    for a,b in omissions(align(ref,x)[1]):
                        matched=[exact_span(track,a,b) for track in tracks]
                        count.update(n=1,alphanumeric=int(bool(re.search('[0-9a-z]',ref[a:b]))),
                                     han=int(bool(re.fullmatch('[一-鿿]+',ref[a:b]))),
                                     otherASR=int(matched[0]),eitherReview=int(any(matched[1:])),
                                     bothReviews=int(all(matched[1:])),anyOfThree=int(any(matched)),
                                     long=int(b-a>=4),longAnyOfThree=int(b-a>=4 and any(matched)))
                        for k,v in row['output'].items():
                            count[k]+=int(exact_span(align(ref,normalize(v))[1],a,b))
    assert workers==scores['models']
    for k,v in data.items():
        for label,metrics in scores['summary']['all'][k].items():
            assert v['raw']['n']==metrics['spans'] and v['raw'][label]==metrics['restored']
    save(out/'natural17.json',dict(results=data,source=digest(out/'scores17.json')))
    print(data)


if __name__=='__main__':
    run(*map(Path,sys.argv[1:]))
