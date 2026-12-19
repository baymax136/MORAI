"""Time localization under genuine simultaneous speech.

The order of two people speaking at once is not well defined. Character
error vs a concatenation is therefore not a primary measure here. Identify
the annotated turns that lost all distinctive trigrams in the first pass.
An alert must point into that turn, not just the same file. Independent
of a hit, measure exact recovery in the body, never in a sidebar caption.
"""
from collections import Counter,defaultdict
from pathlib import Path
from statistics import median
import argparse,re
from field19 import letters,data,save,digest,fingerprint
from score19 import paired_data
from concurrent19 import SPLIT

FILLERS=re.compile('[嗯噢唔哦呃啊哈诶欸呀哎哟咦唉]|(.)'+r'\1{2,}')
SYSTEMS=('Qwen','1.8','4B','auto')


def words(s,k):
    return {s[j:j+k] for j in range(len(s)-k+1)}


def parts(item,x):
    """Ignore turns that are indistinguishable from another turn."""
    lines=[letters(z['text']) for z in item['turns']]
    signal=words(letters(x),3)
    for j,t in enumerate(lines):
        if len(t)<5 or len(set(FILLERS.sub('',t)))<4:
            continue
        distinctive=words(t,3)
        for k,z in enumerate(lines):
            if k!=j:
                distinctive-=words(z,3)
        if len(distinctive)<3:
            continue
        ref=item['turns'][j]
        yield dict(speaker=ref['speaker'],lo=ref['lo'],hi=ref['hi'],target=t,
                   seen=len(distinctive&signal),distinct=distinctive)


def amount(intervals,ms):
    total=0
    after=0
    for a,b in sorted(intervals):
        total+=max(0,min(ms,b)-max(a,after))
        after=max(after,b)
    return total/max(ms,1)


def detection(item,x,audit):
    info=list(parts(item,x))
    missed=[z for z in info if not z['seen']]
    length=round(item['seconds']*1000)
    possible=bool(audit.get('possibleMulti'))
    marked=bool(audit.get('manual') and audit.get('reviewMs'))
    center=sum(audit['reviewMs'])/2 if marked else -1
    # Unrelated temporal coverage is measured on exactly the marked rows.
    if marked:
        assert 0<=min(audit['reviewMs'])<max(audit['reviewMs'])<=length+1
    stats=Counter(n=1,turns=len(info),missingTurns=len(missed),filesMissing=bool(missed),
                  marked=marked,trigger=possible,triggerMissing=possible and bool(missed),
                  markedMissing=marked and bool(missed),presence=bool(audit.get('presence')),
                  windowMs=(audit['reviewMs'][1]-audit['reviewMs'][0]) if marked else 0,
                  syncSpreadMs=item['syncSpread']/16.)
    for tolerance in (0,200):
        which=[z for z in missed if marked and z['lo']-tolerance<=center<=z['hi']+tolerance]
        name=str(tolerance)
        stats['center'+name]=int(bool(which))
        stats['presenceCenter'+name]=int(bool(which) and bool(audit.get('presence')))
        stats['turnsCenter'+name]=len(which)
        stats['uniform'+name]=amount([(v['lo']-tolerance,v['hi']+tolerance)
                                      for v in missed],length) if marked else 0.
    return stats,info


def evaluate(work,name,version):
    rows,proof=paired_data(work,version,name)
    stats=Counter()
    systems=defaultdict(Counter)
    spread=[]
    timed=data(work,name)
    for row,item in zip(rows,timed,strict=True):
        x=row['input']
        z,turns=detection(item,x,row['audit'])
        stats.update(z)
        spread.append(item['syncSpread']/16.)
        for label in SYSTEMS:
            out=letters(row['output'][label])
            before=letters(x)
            current=words(out,3)
            scores=systems[label]
            scores.update(n=1,changed=int(out!=before))
            for rec in turns:
                a=rec['seen']
                b=len(rec['distinct']&current)
                scores.update(eligible=1,distinct=len(rec['distinct']),kept=b,
                              exact=rec['target'] in out,lostExact=rec['target'] in before and rec['target'] not in out,
                              newlyLost=bool(a and not b),anyRecovered=not a and bool(b),
                              fullyRecovered=not a and rec['target'] in out)
    stats['syncMaxMs']=max(spread)
    stats['syncMedianMs']=median(spread)
    stats['syncMeanMs']=round(stats.pop('syncSpreadMs')/len(rows),3)
    for k in ('uniform0','uniform200'):
        stats[k]=round(stats[k],3)
    assert systems['Qwen']['anyRecovered']==systems['Qwen']['fullyRecovered']==0
    print(name,dict(stats),flush=True)
    for label,s in systems.items():
        print(label,' '.join(f'{k}={v}' for k,v in s.items()),flush=True)
    return dict(counts=dict(stats),systems=dict(systems),proof=proof,
                times=fingerprint([z['turns'] for z in timed]))


if __name__=='__main__':
    assert __debug__
    p=argparse.ArgumentParser()
    p.add_argument('work',type=Path)
    p.add_argument('version')
    p.add_argument('output',type=Path)
    p.add_argument('names',nargs='+',choices=SPLIT.values())
    args=p.parse_args()
    result={s:evaluate(args.work,s,args.version) for s in args.names}
    save(args.output,dict(panels=result,script=digest(Path(__file__)),
          rule='No distinctive 3-grams in the draft for a turn with >=3 such grams, >=5 normalized characters, >=4 distinct content characters. Review window midpoint within the annotated turn. 200 ms sensitivity separately.'))
