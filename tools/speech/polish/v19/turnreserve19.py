"""An extra diagnostic for spontaneous self-corrections, selected before any decoding.

Only unmodified headset intervals. Select independently of ASR or post-editing.
Neighbor and speaker guards also apply across every previously seen panel.
A transcript cue is a reason to sample, never a gold label for changing words.
"""
from pathlib import Path
from collections import Counter
import argparse,re
from field19 import data,h,fingerprint,letters,digest
from additional19 import blocked,PANELS
from integrity19 import extra_panels
from written19 import tests
from headset19 import labels,FORBID
from pauseclip19 import state,claim,check,finish
from concurrent19 import GUARD

NAME='turnreserve19'
PATTERNS={
    'explicit':r'不不不|我重说|我重新说|换个说法|不对不|记反|搞错|口误|说错|说反|讲错|我指的是|说的不对|说的应该是|我说的是|准确地说|我是说|我的意思是',
    'repeated':r'([一-鿿]{2,5})(?:啊|呃|哦|等下|嗯|哎|那个|等一下|我想想|[一-鿿]){0,5}(?:不对|不不|不是|应该|算了|(?<=[嗯哦哎呃啊])不|应该是|那就|改成|改为).{0,7}\1',
    'value':r'[零〇一二三四五六七八九十两百千万0-9]{1,5}(个|人|次|万|号|点|名|岁|年|月|分钟|颗|张|套|位|天|块|多|种|周|楼|家|米|千|辆|日|倍|元|台).{0,4}(?:呃|呢|哦|啊|哎|不|错|应该|改|换|嗯|对|还|那|就是).{0,4}[零〇一二三四五六七八九十两百千万0-9]{1,5}\1',
    'interrupted':r'(?:[嗯呃哦啊哎欸噢诶哎呀]{1,3}不(?:是|对|不|[一-鿿])|(?<![答看讲说])不对(?=[呃哦啊是我应得要换还那才])|不是不是|或者说是|算了还是|哎等下)',
    'negative':r'不是.{1,12}(?:而是|是说|应该|是[一-鿿]|我的)|不是说|不应该|并不|没说过|还没决定|不代表',
    'switch':r'改[成为到]|换[成为到]|改时间|改一下|要不然就|算了还是|最后决定'
}
CUES={k:re.compile(s)for k,s in PATTERNS.items()}


def pool(work):
    folder=work/'ali-Headset'
    for meeting,lanes in sorted(labels(folder).items()):
        for speaker,(path,size,line) in sorted(lanes.items()):
            for i,(a,_,_,_) in enumerate(line):
                if not 0<=a<size:
                    continue
                text=''
                cuts=[]
                for j,(start,b,_,t) in enumerate(line[i:i+6],i):
                    if b>size or b-a>18*16000 or FORBID.search(t) or (j>i and not 0<=start-line[j-1][1]<=32000):
                        break
                    text+=t
                    cuts.append((start,b,t))
                    phrase=letters(text)
                    if len(phrase)>92:
                        break
                    if len(phrase)<10 or b-a<32000:
                        continue
                    cue=next((k for k,v in CUES.items()if v.search(phrase)),None)
                    if not cue:
                        continue
                    # Headset intervals may include another speaker on other
                    # microphones. Exclude heavy overlap and record the fraction.
                    overlap=0
                    for other,(_,_,events) in lanes.items():
                        if other==speaker:
                            continue
                        overlap+=sum(max(0,min(b,v)-max(a,u))for u,v,*_ in events if u<b and v>a)
                    if overlap>.25*(b-a):
                        continue
                    lo=a-min(2400,max(0,(a-(line[i-1][1] if i else 0))//2))
                    hi=b+min(2880,max(0,((line[j+1][0] if j+1<len(line)else size)-b)//2))
                    assert 0<=lo<hi<=size
                    turns=[dict(lo=(u-lo)//16,hi=(v-lo)//16,text=y)for u,v,y in cuts]
                    yield dict(session=meeting,speaker=speaker,code=f'{meeting}_{speaker}@{lo}-{hi}',
                               source='AliMeeting headset',part=folder.name,file=path,start=lo,stop=hi,
                               seconds=(hi-lo)/16000.,turns=turns,expected=text,cue=cue,overlap=round(overlap/(b-a),5))


def exclusions(work,parent):
    seen,files,times=state(work,extra_panels(work))
    s,_,p=blocked(work,parent)
    seen.update(s)
    files.update(p)
    for name in PANELS:
        for row in data(work,name):
            seen.add(h(row['expected']))
            files.add(row['sha256'])
    seen.update(h(row[k])for row in tests(parent,'renew19')for k in ('input','expected'))
    return seen,files,times


def prepare(work,parent):
    mem=exclusions(work,parent)
    eligible=[]
    for z in pool(work):
        if h(z['expected']) in mem[0] or any(z['start']<d and z['stop']>c for c,d in mem[2][z['session']]):
            continue
        eligible.append(z)
    print('eligible',len(eligible),Counter(z['cue']for z in eligible),flush=True)
    root=work/NAME
    root.mkdir(exist_ok=True)
    def rank(z):
        text=letters(z['expected'])
        m=CUES[z['cue']].search(text)
        edge=min(m.start(),len(text)-m.end())
        return (list(CUES).index(z['cue']),max(0,5-edge),abs(len(text)-39),
                z['overlap'],h('reserve19/'+z['code']))
    picked=[]
    bands=Counter()
    people=Counter()
    for z in sorted(eligible,key=rank):
        if people[z['speaker']]>=7 or bands[z['cue']]>=188:
            continue
        accepted=claim(work,z,mem,root)
        if accepted:
            picked.append(accepted)
            bands[z['cue']]+=1
            people[z['speaker']]+=1
    finish(root,picked,counts=dict(bands),pool=fingerprint(eligible),source=digest(Path(__file__)))
    return check(work,NAME)


def verify(work,parent):
    info=check(work,NAME)
    assert info['source']==digest(Path(__file__))
    seen,files,times=exclusions(work,parent)
    for row in data(work,NAME):
        assert row['sha256']not in files and h(row['expected']) not in seen
        assert CUES[row['cue']].search(letters(row['expected']))
        assert not any(row['start']<b and row['stop']>a for a,b in times[row['session']])
        times[row['session']].append((row['start']-GUARD,row['stop']+GUARD))
        seen.add(h(row['expected']))
        files.add(row['sha256'])
    return info


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('Assertions required')
    p=argparse.ArgumentParser()
    p.add_argument('work',type=Path)
    p.add_argument('parent',type=Path)
    p.add_argument('--create',action='store_true')
    args=p.parse_args()
    if args.create:
        prepare(args.work,args.parent)
    print('verified',verify(args.work,args.parent)['total'])
