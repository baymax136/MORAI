"""Continuous, untouched >=20 s utterances crossing the deployed WAV split.

Hold-out selection by time, speaker, length and reference content only.
Never consumes a recognizer, an ASR hypothesis or a previous model score.
"""
from pathlib import Path
import argparse,re
from bisect import bisect_left
from collections import Counter
from field19 import data,digest,h,letters,fingerprint,raw
from freshintent19 import history
from headset19 import labels,FORBID
from concurrent19 import GUARD
from pauseclip19 import claim,finish,check

NAME='sessions19'
LIGHT=set('是有在一二三四五六七八九十的啊嗯呢么呃哪吧咱我你他她它们这那人一个就于与但和也或会要能了还都得着去来想可又做别才说知为道到再没嘛')
SKIP=re.compile('比如|然后|一下|所以|可能|就是|我们|他们|应该|什么|那个|时候|这样|情况|东西|大家|觉得|问题|这个|这些|其实|比较|的话|因为|如果|或者|没有|不是|还有|一样|好了|需要|但是|对于|这样|是不是|包括|主要|可以|咱们|怎么|感觉|一些|其实|这样子|然后呢')


def exclude(work,parent):
    seen,files,times=history(work,parent)
    for row in data(work,'finaloral19'):
        a,b=row['start'],row['stop']
        times[row['session']].append((a-GUARD,b+GUARD))
        files.add(row['sha256'])
        seen.add(h(row['expected']))
    return seen,files,times


def repeated(s):
    short=0
    for i in range(max(0,len(s)//2-8)):
        for n in (2,3,4,5):
            term=s[i:i+n]
            if SKIP.search(term)or len(set(term)-LIGHT)<2:continue
            if term in s[max(i+22,len(s)//2+5):]:
                short=max(short,n)
    return short


def pool(work,mem):
    for source in ('Headset','Eval','Test'):
        folder=work/('ali-'+source)
        for session,lanes in sorted(labels(folder).items()):
            if len(lanes)<2:continue
            taken=sorted(mem[2][session])
            for person,(path,size,line) in sorted(lanes.items()):
                other=sorted(z for who,(_,_,turns) in lanes.items()if who!=person for z in turns)
                starts=[z[0] for z in other]
                for i,(a,b,p,t) in enumerate(line):
                    if a<0 or b>size:continue
                    lo=a-min(2000,max(0,(a-(line[i-1][1]if i else 0))//2))
                    sentence=''
                    pieces=[]
                    for j,(u,b,_,part)in enumerate(line[i:i+13],i):
                        if (b>size or b-lo>24*16000 or FORBID.search(part)or
                                j>i and not 0<=u-line[j-1][1]<=24000):break
                        hi=b+min(2560,max(0,((line[j+1][0]if j+1<len(line)else size)-b)//2))
                        if (hi-lo)>24*16000 or any(lo<d and hi>c for c,d in taken):break
                        pieces.append(dict(text=part,lo=(u-lo)//16,hi=(b-lo)//16))
                        sentence+=part
                        if hi-lo<20*16000 or len(pieces)<2:continue
                        clean=letters(sentence)
                        if not 43<=len(clean)<=156 or h(sentence)in mem[0]:continue
                        overlap=sum(max(0,min(d,hi)-max(c,lo))for c,d,*_ in other[:bisect_left(starts,hi)]if d>lo)
                        if overlap>.10*(hi-lo):continue
                        yield dict(session=session,speaker=person,part=folder.name,file=path,
                            source='AliMeeting headset',code=f'{session}_{person}@{lo}-{hi}',
                            start=lo,stop=hi,seconds=(hi-lo)/16000.,expected=sentence,repeated=repeated(clean),
                            turns=list(pieces),overlap=round(overlap/(hi-lo),6))


def select(work,parent,save):
    memory=exclude(work,parent)
    candidates=list(pool(work,memory))
    print('available',len(candidates),'sessions',len(set(v['session']for v in candidates)),
          'anchors',Counter(v['repeated']for v in candidates),flush=True)
    if not save:return
    df=work/NAME
    df.mkdir(exist_ok=True)
    people,meetings=Counter(),Counter()
    selected=[]
    for v in sorted(candidates,key=lambda u:(-u['repeated'],u['overlap']>0,h('WAV19/'+u['code']))):
        if people[v['speaker']]>=5 or meetings[v['session']]>=10:continue
        if (item:=claim(work,v,memory,df)):
            selected.append(item)
            people[v['speaker']]+=1
            meetings[v['session']]+=1
        if len(selected)==400:break
    finish(df,selected,selector=digest(Path(__file__)),pool=fingerprint(candidates),
           repeated=sum(v['repeated']>1 for v in selected))


def confirm(work,parent):
    meta=check(work,NAME)
    assert meta['selector']==digest(Path(__file__))
    texts,files,times=exclude(work,parent)
    for v in data(work,NAME):
        assert h(v['expected'])not in texts and v['sha256']not in files
        seq=times[v['session']]
        a,b=v['start'],v['stop']
        assert 20*16000<=b-a<=24*16000 and v['overlap']<=.10
        assert not any(a<d and b>c for c,d in seq)
        assert v['repeated']==repeated(letters(v['expected']))
        texts.add(h(v['expected']))
        files.add(v['sha256'])
        seq.append((a-GUARD,b+GUARD))
    return meta


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Run with assertions')
    p=argparse.ArgumentParser()
    for k in ('work','parent'):p.add_argument(k,type=Path)
    p.add_argument('action',choices=('pool','create','verify'))
    args=p.parse_args()
    if args.action!='verify':
        select(args.work,args.parent,args.action=='create')
    if args.action!='pool':print('verified',confirm(args.work,args.parent)['total'])
