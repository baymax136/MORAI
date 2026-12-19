"""Aggregate isolation checks for intervention training, without exposing test items."""
from pathlib import Path
import sys
from field19 import load,save,digest,fingerprint,h,data
from written19 import tests
from reach19 import cases
from finalspeech19 import EXTRA,FINAL


def panels(work,parent):
    earlier=load(work/'lock19.json')['data']
    audio=[*earlier['audio'],*earlier['synthetic'],*EXTRA,*FINAL,'finaloral19']
    blocked={k:{h(r[slot])for r in data(work,k)for slot in ('expected','original') if slot in r}for k in audio}
    # The inherited inventory includes the very training meetings from
    # which we sample speaker turns. Isolate on the held-out days only.
    blocked['conference19']={h(r['expected'])for r in data(work,'conference19') if r['split']!='train'}
    for key in [*earlier['text'],'renew19','finaltext19']:
        if key in ('reach19','ordercheck19'):
            blocked[key]={h(c+r[t]) for r in cases(key=='ordercheck19') for c in ('',r['context']) for t in ('draft','target')}
        else:
            blocked[key]={h(r[t])for r in tests(parent,key)for t in ('input','expected')}
    return blocked


def audit(work,parent,root):
    meta=load(root/'manifest.json')
    assert meta['sha']==digest(root/'examples.json') and meta['registry']==digest(root/'registry.json')
    hashes=load(root/'registry.json')
    parts={k:set(v)for k,v in hashes.items()}
    assert not parts['train']&parts['valid']
    tests0=panels(work,parent)
    overlap={side:{k:len(v&scope)for k,v in tests0.items()}for side,scope in parts.items()}
    totals={side:sum(counts.values())for side,counts in overlap.items()}
    print('intersections',totals,flush=True)
    assert sum(totals.values())==0
    return dict(training=meta['sha'],registry=meta['registry'],hashes={k:fingerprint(sorted(t))for k,t in tests0.items()},
                overlap=overlap,proof=digest(Path(__file__)))


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Assertions required')
    w,p=map(Path,sys.argv[1:3])
    root=w/sys.argv[3]
    evidence=audit(w,p,root)
    target=root/'isolation.json'
    if not target.exists():
        save(target,evidence)
    assert load(target)==evidence

