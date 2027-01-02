"""Report real input/output differences as well as reference alignments.

A deleted reference phrase can re-align with pre-existing words when a
rewriter removes other material. Such a match is not a new copy. Also
count a conservative subset with higher word count and lower edit distance.
These are transcript diagnostics, not independent judgements of audibility.
"""
from collections import Counter,defaultdict
from pathlib import Path
import argparse
from field19 import save,digest,letters,fingerprint
from score19 import paired_data,HAN,omissions,exact_span,align


def copies(text,word):
    return sum(text.startswith(word,k)for k in range(len(text)-len(word)+1))


def gaps(ref,x):
    score,locations,_=align(ref,x)
    return score,[(i,j)for i,j in omissions(locations)if HAN.fullmatch(ref[i:j])]


def additions(x,y):
    if len(y)<=len(x):return
    p=next((i for i,(a,b)in enumerate(zip(x,y))if a!=b),len(x))
    n=len(y)-len(x)
    if n<2 or y[p+n:]!=x[p:]:return
    # Repeated characters can shift the spelling of the same pure edit.
    while p>=0 and y[p+n:]==x[p:]:
        yield p,y[p:p+n]
        p-=1


def measure(ref,x,y,src,areas):
    result=Counter(rows=1,spans=len(areas),matched=0,newCopy=0,improving=0,pure=0,complete=0,
                   insertions=0,supportedInsertion=0,unsupportedInsertion=0,contextInsertion=0)
    if x==y:return result
    cost,spots,_=align(ref,y)
    used=Counter()
    adds=list(additions(x,y))
    for a,b in areas:
        if not exact_span(spots,a,b):continue
        word=ref[a:b]
        result['matched']+=1
        if used[word]>=copies(y,word)-copies(x,word):continue
        used[word]+=1
        result['newCopy']+=1
        if cost>=src:continue
        result['improving']+=1
        result['complete']+=int(not cost)
        if (spots[a],word)in adds and src-cost==len(word):result['pure']+=1
    if adds and any(HAN.fullmatch(w)for _,w in adds):
        result['insertions']=1
        # A single pure insertion can reduce edit cost even when repeated
        # words or surrounding transcript errors split one omission into two.
        supported=src-cost==len(y)-len(x)
        result['supportedInsertion']=int(supported)
        result['unsupportedInsertion']=int(not supported)
        if supported:
            for p,word in adds:
                lo=max(p-2,0)
                hi=min(p+len(word)+2,len(y))
                if y[lo:hi]in ref and copies(y,word)>copies(x,word):
                    result['contextInsertion']=1
                    break
    assert result['pure']<=result['improving']<=result['newCopy']<=result['matched']<=result['spans']
    return result


def check():
    def test(r,x,y):
        return measure(r,x,y,*gaps(r,x))
    assert test('项目合同发票','项目发票','项目合同发票')['pure']==1
    assert test('今天真冷','真冷','今天真冷')['contextInsertion']==1
    assert test('项目合同发票','项目发票','项目发票合同')['unsupportedInsertion']==1
    assert test('说明说明情况','说明情况','说明说明情况')['pure']==1
    assert test('项目说明说明情况','项目说明情况','说明情况')['newCopy']==0
    assert test('甲乙丙丁戊','甲戊','甲乙丙戊')['matched']==0
    assert test('你的好友张三','你的好友','你的好友张三')['pure']==1
    assert copies('哈哈哈','哈哈')==2


def run(work,version,panels):
    check()
    sources={}
    tables={}
    reasons=Counter()
    total=defaultdict(Counter)
    for k in panels:
        rows,sources[k]=paired_data(work,version,k,True)
        score=defaultdict(Counter)
        for row in rows:
            x,ref=letters(row['input']),letters(row['expected'])
            base,areas=gaps(ref,x)
            info=row['audit']
            for name,value in row['output'].items():
                y=letters(value)
                z=measure(ref,x,y,base,areas)
                score[name].update(z)
                total[name].update(z)
                if name!='auto':continue
                if x!=y:
                    delta=align(ref,y)[0]-base
                    reasons.update(changes=1,improved=int(delta<0),tied=int(delta==0),worse=int(delta>0),
                                   damage=int(base==0 and delta>0))
                for tag in ('keepRestart','mixedReview','polarityReview','clockRestored',
                        'coverageReview','syllableVerified','manual','possibleMulti','rhoticPatch','incompleteCheck'):
                    reasons[tag]+=int(bool(info.get(tag)))
        tables[k]=score
    for key in ('files','script','model'):
        assert len({q[key]for q in sources.values()})==1
    assert all(z['rows']==total['auto']['rows']for z in total.values())
    result=dict(summary=total,panels=tables,diagnostics=reasons,inputs=sources,identity=fingerprint(sources),
                script=digest(Path(__file__)))
    print(reasons,flush=True)
    for key,value in total.items():print(key,dict(value),flush=True)
    return result


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Assertions required')
    p=argparse.ArgumentParser()
    p.add_argument('work',type=Path)
    p.add_argument('version')
    p.add_argument('output',type=Path)
    p.add_argument('panels',nargs='+')
    args=p.parse_args()
    save(args.output,run(args.work,args.version,args.panels))
