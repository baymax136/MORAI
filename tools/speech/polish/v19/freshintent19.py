"""Hold out additional spontaneous turns. No ASR signal participates in selection.

Uses only untouched intervals from AliMeeting. Clips are taken from the original
microphone channel in one piece. A hesitation or a repeated word is a cue for
later listening, never an annotation authorizing a change. Local evaluation only.
"""
from pathlib import Path
from collections import Counter
from bisect import bisect_left
import re,sys
from field19 import data,letters,h,digest,fingerprint,load
from headset19 import labels,FORBID
from concurrent19 import GUARD
from pauseclip19 import claim,check,finish
from written19 import authored
from arraysets19 import memory,SINGLE,MIXED
from finalspeech19 import FINAL

NAME='finaloral19'
F=r'(?:呃|啊|嗯|哦|诶|哎|额|就是|那个|这个|哈|呀|唉|呢|吧)'
Q=r'[一二三四五六七八九十百千万两零几多0-9]{1,5}'
U=r'(月份|分钟|小时|个人|个|台|块|米|日|号|年|月|点|天|岁|周|次|倍|种|个多|家|名|本|万|位|笔|元|组|层|楼|页|颗|张|种|方面|部分|款)'
PATTERNS={
    'explicit': r'口误|我(?:说|讲|记|搞|弄|想)(?:反|错)|重新说|说反了|说错|不太准确|应该说|应该叫|换个说法|改个说法|准确.{0,2}说|说的是|不是这个意思|不不不|我的意思|我指的|纠正|我收回',
    'denial': r'不[嗯哦啊哎呃]{1,3}(?:不|是)|(?:呃|哦|哎|啊)(?:不不|不对|不是|不应该|不应该叫)|说错了|讲错|不对(?:不对|应该|应当|啊|呃|就是|哦|哎|我|他|应该是|是)|不(?:是|对)不(?:是|对)|算了还是|也不是说',
    'value':Q+U+r'.{0,4}(?:不|应该|就是|[嗯哦啊哎呃那额]|大概|换|记得|还|其实|是|有).{0,3}'+Q+r'\1',
    'parallel':r'([一-鿿]{2,5}).{1,5}'+F+r'+(?:应该|或者说|说|是|不|好像|大概|可能)?\1(?!\1)',
    'restart':r'([一-鿿]{2,5})'+F+r'+(?:是|我|就是|那|不|对|大概|比较|我的)?[一-鿿]{1,6}\1',
    'interrupt':r'(?:不是|不对|不应该|不不|应该是|换成|就是|改成|不算|应该说|或者说)'+F+r'+.{1,8}(?:了|吧|啊|是|就是|那|呢|然后)',
    'qualify': r'可能应该|或者说(?:是|我们|这个|我)|应该(?:叫|算|是|说)|换成|改成|改到|换到|改为|换为|不应该是|并不是|不是说|不得不|要不还是'
}
RULES={k:re.compile(x)for k,x in PATTERNS.items()}
QUOTAS=dict(zip(PATTERNS,[260,310,230,280,260,180,130]))


def history(work,parent):
    seen,hashes,clock=memory(work,parent)
    for panel in (SINGLE,MIXED,*FINAL):
        for z in data(work,panel):
            hashes.add(z['sha256'])
            seen.add(h(z['expected']))
            if panel in (SINGLE,MIXED):
                margin=GUARD+abs(z['shift'])+z['syncSpread']
                clock[z['session']].append((z['start']-margin,z['stop']+margin))
    seen.update(h(row[k]) for row in authored('finaltext19')for k in ('input','expected'))
    return seen,hashes,clock


def pool(work,used):
    for origin in ('Headset','Eval','Test'):
        folder=work/('ali-'+origin)
        for session,lanes in sorted(labels(folder).items()):
            if len(lanes)<2:
                continue
            taken=sorted(used[2][session])
            for person,(path,size,line) in sorted(lanes.items()):
                other=sorted(z for who,(_,_,turns) in lanes.items()if who!=person for z in turns)
                starts=[z[0]for z in other]
                for i,(a,b,p,text) in enumerate(line):
                    if a<0 or b>size:
                        continue
                    lo=a-min(2400,max(0,(a-(line[i-1][1]if i else 0))//2))
                    sentence=''
                    pieces=[]
                    for j,(u,b,_,part)in enumerate(line[i:i+4],i):
                        if (b>size or b-a>17*16000 or FORBID.search(part)
                                or j>i and not 0<=u-line[j-1][1]<=21000):
                            break
                        hi=b+min(2880,max(0,((line[j+1][0]if j+1<len(line)else size)-b)//2))
                        if any(lo<d and hi>c for c,d in taken):
                            break
                        sentence+=part
                        pieces.append(dict(text=part,lo=(u-lo)//16,hi=(b-lo)//16))
                        clean=letters(sentence)
                        if len(clean)>91:
                            break
                        if not (len(clean)>=12 and b-a>=35200) or h(sentence)in used[0]:
                            continue
                        cat=next((k for k,v in RULES.items()if v.search(clean)),None)
                        if not cat:
                            continue
                        overlap=sum(max(0,min(d,b)-max(c,a))for c,d,*_ in other[:bisect_left(starts,b)]if d>a)
                        if overlap>.12*(b-a):
                            continue
                        yield dict(session=session,speaker=person,part=folder.name,file=path,
                            source='AliMeeting headset',code=f'{session}_{person}@{lo}-{hi}',
                            start=lo,stop=hi,seconds=(hi-lo)/16000.,expected=sentence,cue=cat,
                            turns=list(pieces),overlap=round(overlap/(b-a),6))


def select(work,parent):
    df=work/NAME
    df.mkdir(exist_ok=True)
    memory=history(work,parent)
    candidates=list(pool(work,memory))
    print('available',len(candidates),Counter(z['cue']for z in candidates),flush=True)
    def rank(z):
        x=letters(z['expected'])
        mat=RULES[z['cue']].search(x)
        return (list(RULES).index(z['cue']),max(0,6-min(mat.start(),len(x)-mat.end())),
                z['overlap']>0,abs(len(x)-36),h('Oral19-'+z['code']))
    speakers,bands=Counter(),Counter()
    chosen=[]
    for v in sorted(candidates,key=rank):
        if speakers[v['speaker']]>=8 or bands[v['cue']]>=QUOTAS[v['cue']]:
            continue
        clip=claim(work,v,memory,df)
        if clip is not None:
            chosen.append(clip)
            speakers[v['speaker']]+=1
            bands[v['cue']]+=1
    finish(df,chosen,selector=digest(Path(__file__)),counts=dict(bands),pool=fingerprint(candidates))


def verify(work,parent):
    meta=check(work,NAME)
    seen,files,periods=history(work,parent)
    assert meta['selector']==digest(Path(__file__))
    for z in data(work,NAME):
        assert RULES[z['cue']].search(letters(z['expected']))
        assert h(z['expected'])not in seen and z['sha256']not in files
        assert not any(z['start']<d and z['stop']>c for c,d in periods[z['session']])
        periods[z['session']].append((z['start']-GUARD,z['stop']+GUARD))
        seen.add(h(z['expected']))
        files.add(z['sha256'])
    return meta


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('Runtime checks required')
    w,p=map(Path,sys.argv[1:3])
    if sys.argv[3:]==['create']:
        select(w,p)
    print('verified',verify(w,p)['total'],flush=True)
