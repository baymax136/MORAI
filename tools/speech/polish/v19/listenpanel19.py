"""Blind note-taking on natural audio. This measures a conservative subset.

No engine output after dictation affects selection. In each eligible recording
choose one aligned multi-character Han omission, uniformly. Exclude the
separate deletion-only panel. Include intact controls. The reviewer types a
short transcript before seeing any reference, draft or engine output for a
test recording. A mismatch does not establish that the audio lacked a word.

An automatic recovery must raise the copy count in the output, reduce its
character distance and match the exact reference interval. Detecting a clip
for review is deliberately counted separately from recovering the phrase.
"""
import argparse,random,re
from collections import Counter
from pathlib import Path
from field19 import load,digest,fingerprint,letters
from trialgate19 import guard,parser,first,once,paired,ROOMS
from score17 import align,omissions,exact_span
from attributed19 import copies
from flowtrial19 import select as flow_select
from blindlisten19 import listen

SEED=1903512
GAPS=260
INTACT=56
SCRIPT=Path(__file__).resolve()
PLAN='last-ears'
NOTES='last-notes'
BINDING='last-bound'


def flow(work):
    chosen,meta=flow_select(work,'third')
    assert load(work/'flowtrial-third'/'plan.json')==dict(rows=chosen,proof=meta)
    return {z[2]for z in chosen}


def inventory(a,lock,proof):
    rng=random.Random(SEED)
    excluded=flow(a.work)
    positive=[];control=[]
    for k in ROOMS:
        clips,entries=first(a.work,k,lock,proof)
        for j,(row,heard) in enumerate(zip(clips,entries,strict=True)):
            if row['sha256']in excluded:continue
            src=letters(row['expected'])
            draft=letters(heard[0])
            distance,indices,_=align(src,draft)
            gaps=[(i,b)for i,b in omissions(indices) if re.fullmatch('[一-鿿]+',src[i:b])]
            if gaps:
                i,b=rng.choice(gaps)
                side=positive
            elif distance==0 and re.fullmatch('[一-鿿]{10,85}',src):
                n=rng.choice((2,2,3,4))
                i=rng.randrange(0,len(src)-n+1)
                b=i+n
                if copies(src,src[i:b])!=1:continue
                side=control
            else:continue
            ms=round(row['seconds']*1000)
            window=min(6800,ms)
            mid=round((i+b)*ms/(2*len(src)))
            start=max(0,min(ms-window,mid-window//2))
            side.append(dict(panel=k,row=j,sha=row['sha256'],role='gap' if gaps else 'intact',
                        interval=[i,b],ms=[start,start+window]))
    rng.shuffle(positive);rng.shuffle(control)
    chosen=positive[:GAPS]+control[:INTACT]
    assert len(chosen)==len({z['sha']for z in chosen})
    rng.shuffle(chosen)
    return dict(items=chosen,pool=[len(positive),len(control)],order=fingerprint(chosen),
                seed=SEED,excluded=len(excluded),script=digest(SCRIPT),lock=digest(a.lock))


def attach(a,lock,proof,plan,notes):
    items=plan['items']
    assert set(notes)=={str(i) for i in range(len(items))}
    clips={k:first(a.work,k,lock,proof)for k in ROOMS}
    seen=[]
    for n,case in enumerate(items):
        r,obs=clips[case['panel']]
        j=case['row']
        ref=letters(r[j]['expected'])
        x=letters(obs[j][0])
        start,end=case['interval']
        sample=notes[str(n)]
        assert type(sample)is str and len(sample)<=150
        note=letters(sample)
        at=align(ref,note)[1]
        word=ref[start:end]
        hit=exact_span(at,start,end)
        before=start>0 and at[start-1]>=0 and at[start-1]==at[start]-1
        after=end<len(ref) and at[end]>=0 and at[end]==at[end-1]+1
        strict=(hit and (before or after) and copies(ref,word)==1 and (case['role']=='intact' or word not in x))
        seen.append(dict(literal=word in note,aligned=hit,strict=bool(strict)))
    return dict(method=digest(SCRIPT),order=plan['order'],source=fingerprint(notes),flags=seen,
                n=len(items),assistantOnly=True)


def report(a,lock,proof,plan,tag):
    tables={}
    source={}
    bank={}
    for k in ROOMS:
        bank[k],source[k]=paired(a,k,lock,proof)
    for case,note in zip(plan['items'],tag['flags'],strict=True):
        row=bank[case['panel']][case['row']]
        ref=letters(row['expected']);x=letters(row['input'])
        lo,hi=case['interval']
        cue=ref[lo:hi]
        previous=align(ref,x)[0]
        q=row['audit']
        for category in ['all','literal','aligned','strict']:
            if category!='all' and not note[category]:continue
            stats=tables.setdefault(case['role'],{}).setdefault(category,Counter())
            stats.update(n=1,internal=int(lo>0 and hi<len(ref)),width=hi-lo,
                         possibleClip=int(bool(q.get('possibleMulti'))),
                         timeClip=int(bool(q.get('reviewMs'))),manualClip=int(bool(q.get('manual'))),
                         acceptedClip=int(bool(q.get('accepted'))))
            for k,value in row['output'].items():
                y=letters(value)
                error,at,_=align(ref,y)
                found=exact_span(at,lo,hi)
                added=found and copies(y,cue)>copies(x,cue)
                stats[k+'At']+=int(found)
                stats[k+'Gained']+=int(added and error<previous)
                stats[k+'Worse']+=int(error>previous)
                stats[k+'Same']+=int(y==x)
    return dict(tables=tables,pool=plan['pool'],inputs=source,plan=plan['order'],notes=fingerprint(tag),
                lock=digest(a.lock),method=digest(SCRIPT),assistantOnly=True)


def work(a):
    lock,proof=guard(a)
    bank=a.work/(PLAN+'.json')
    fixed=a.work/(BINDING+'.json')
    if a.mode=='listen':
        plan=load(bank)
        assert plan['lock']==digest(a.lock) and plan['script']==digest(SCRIPT)
        assert fingerprint(plan['items'])==plan['order']
        print(listen(a.work,plan['items'],a.ids))
        return
    plan=inventory(a,lock,proof)
    once(bank,plan)
    if a.mode=='plan':
        print('ear panel',len(plan['items']),plan['order'])
        return
    tag=attach(a,lock,proof,plan,load(a.work/(NOTES+'.json')))
    once(fixed,tag)
    if a.mode=='seal':
        print('sealed',tag['n'],digest(fixed))
    elif a.mode=='score':
        assert a.tag and a.tag==digest(fixed)
        out=report(a,lock,proof,plan,tag)
        once(a.output,out)
        print(out['tables'])


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Assertions required')
    p=argparse.ArgumentParser()
    parser(p)
    p.add_argument('mode',choices=['plan','listen','seal','score'])
    p.add_argument('ids',nargs='*',type=int)
    p.add_argument('--tag')
    work(p.parse_args())
