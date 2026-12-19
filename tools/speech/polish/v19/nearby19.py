"""Real cross-turn reuse and quiet, short utterances in continuous headset audio.

Membership depends on transcript repetition, timing and waveform energy
only. Neither a model nor a transcript of recognition is consulted.
The target span is never passed to the decoder or the editor.
"""
from pathlib import Path
from collections import Counter
import numpy as np
import re,sys
from field19 import h,letters,save,load,data,fingerprint,digest
from pauseclip19 import state,claim,finish,check
from headset19 import labels,FORBID


SKIP=re.compile(r'然后|这个|那个|这边|的话|就是|还有|因为|所以|我们|你们|咱们|他们|对对|这块|自己|一下|一个|感觉|觉得|那么|这样|这儿|那儿|没有|现在|可以|问题|情况|东西|有些|有一|一些|[嗯呃呀啊哎嘛哈哦噢欸吧呢哟]|(.)\1\1')
PANEL=('nearbydev','nearby19')
AMOUNT=((200,120),(400,280))


def reused(turns):
    rows=[]
    for i,z in enumerate(turns):
        if not i or len(z)<4:
            continue
        y=''.join(turns[:i])
        for n in range(4,min(7,len(z),len(y))+1):
            for j in range(len(z)-n+1):
                u=z[j:j+n]
                if (len(set(u))<3 or SKIP.search(u) or not re.fullmatch('[一-鿿]+',u)
                        or not any(u in v for v in turns[:i])):
                    continue
                if len(y)+j-y.rindex(u)-n>=4:
                    rows.append((len(u),len(y)+j,i,u))
    if rows:
        n,offset,index,u=max(rows)
        return dict(kind='again',offset=offset,target=u,partIndex=index,priority=n)


def subdued(terms,turns,wave):
    rows=[]
    for j in range(1,len(turns)-1):
        s=terms[j]
        if (min(len(terms[j-1]),len(terms[j+1]))<4 or not 2<=len(s)<=8 or
                not re.fullmatch('[一-鿿]+',s) or not s.strip('嗯啊哦欸噢啊呃呀哈对是吧好那嘛呢')
                or s in terms[j-1]+terms[j+1]):
            continue
        before,a,b=[float(np.std(wave[u:v].astype('f'))) for u,v,t in turns[j-1:j+2]]
        rate=16000*len(s)/(turns[j][1]-turns[j][0])
        dip=20*np.log10((.5*(before+b)+1)/(a+1))
        if not .8<=rate<18 or dip<2. and not (rate>=6.75 and dip>0.):
            continue
        rows.append((min(14.,dip)+.6*min(9.,rate),j,dip,rate))
    if rows:
        rank,j,dip,rate=max(rows)
        return dict(kind='quiet',offset=sum(map(len,terms[:j])),target=terms[j],partIndex=j,
                    priority=round(rank,6),localDropDb=round(dip,3),pace=round(rate,3))


def pool(folder,blocks):
    result=[]
    for meeting,people in sorted(labels(folder).items()):
        development=int(h('pair'+meeting)[:4],16)%4==0
        for person,(file,size,sequence) in sorted(people.items()):
            competitors=sorted(z for p,v in people.items() if p!=person for z in v[-1])
            wave=np.memmap(folder/file,'<i2','r')
            cursor=0
            for i,(start,_,_,_) in enumerate(sequence):
                if start<0:
                    continue
                while cursor<len(competitors) and competitors[cursor][1]<=start:
                    cursor+=1
                parts=[]
                x=''
                for j,(u,v,p,t) in enumerate(sequence[i:i+7],i):
                    if ((j>i and not 0<=u-sequence[j-1][1]<=34000) or
                            v-start>18.5*16000 or v>size or v<=u or FORBID.search(t) or
                            any(r>start and l<v for l,r in blocks[meeting])):
                        break
                    x+=t
                    if len(x)>114:
                        break
                    parts.append((u,v,t))
                    if len(x)<14 or v-start<60000 or len(parts)<2 or len(letters(x))<14:
                        continue
                    live=0
                    for k in range(cursor,len(competitors)):
                        a,b=competitors[k][:2]
                        if a>=v:
                            break
                        live+=max(0,min(b,v)-max(a,start))
                    if live>.055*(v-start):
                        continue
                    terms=[letters(t) for a,b,t in parts]
                    mark=reused(terms)
                    if not mark and not live and len(terms)>=3:
                        mark=subdued(terms,parts,wave)
                    if not mark or ''.join(terms)!=letters(x):
                        continue
                    offset=mark['offset']
                    assert letters(x)[offset:].startswith(mark['target'])
                    prev=sequence[i-1][1] if i else 0
                    end=sequence[j+1][0] if j+1<len(sequence) else size
                    lo=start-min(2240,max(0,(start-prev)//2))
                    hi=v+min(2560,max(0,(end-v)//2))
                    turns=[dict(lo=(a-lo)//16,hi=(b-lo)//16,text=t) for a,b,t in parts]
                    result.append(dict(session=meeting,speaker=person,start=lo,stop=hi,
                        code=f'{meeting}_{person}@{lo}-{hi}',source='AliMeeting headset',
                        part=folder.name,file=file,expected=x,seconds=(hi-lo)/16000.,
                        turns=turns,overlap=round(live/(v-start),5),development=development,**mark))
            del wave
    return result


def prepare(work):
    mem=state(work,('hesitatedev','hesitate19','intent19'))
    examples=pool(work/'ali-Headset',mem[2])
    print('available',dict(Counter((p['development'],p['kind']) for p in examples)),flush=True)
    def rank(z):
        return (-z['priority'],z['seconds'],h('ordering'+z['code']))
    sessions=set()
    for j,tag in enumerate(PANEL):
        folder=work/tag
        folder.mkdir(exist_ok=True)
        rows=[]
        for k,group in enumerate(('again','quiet')):
            values=[z for z in examples if z['development']==(j==0) and z['kind']==group]
            n=0
            for z in sorted(values,key=rank):
                accepted=claim(work,z,mem,folder)
                if accepted:
                    rows.append(accepted)
                    n+=1
                if n==AMOUNT[j][k]:
                    break
            print(tag,group,n,flush=True)
        assert len(rows)==sum(AMOUNT[j])
        assert not sessions.intersection(z['session'] for z in rows)
        sessions.update(z['session'] for z in rows)
        finish(folder,rows,selector=digest(Path(__file__)),distribution=dict(Counter(q['kind']for q in rows)))
        check(work,tag)


if __name__=='__main__':
    assert __debug__
    prepare(Path(sys.argv[1]))
