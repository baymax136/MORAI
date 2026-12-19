"""Insertion-only repair. A proposed phrase needs aligned phones and distinct ASR views."""
from collections import defaultdict
from dataclasses import dataclass
import re
from audio18 import (HAN,VALID,LITERAL,CRITICAL,NAME_BEFORE,NAME_AFTER,NOISE,
                     clean)
from alignment19 import LATIN
from listen19 import moment

SENSITIVE=re.compile(r'发给|姓名|名叫|女儿|儿子|密码|证件|病历|税率|银行|药物|药量|开车|行车|'
                     r'辩护|保险|收款|借款|收入|退款|转让|报价|涨价|降价|下单|屏蔽|地址|密码|登录|'
                     r'订购|签收|医嘱|手术|快递单|身份证|收件人|开机|关机|注销|验证码|预订|账号|门牌')
UNCERTAIN=re.compile(r'至少|最终|一定|必须|可能|或许|据说|只是|除外|只有|不|尚未|不是|还没|千万|切记|'
                     r'或是|还是|能否|是否|否则|才能|没有|不得|从没|改口|开关|刚才|算了|别|之前|之后|'
                     r'请|仅|记得|仍然|其实|立刻|马上|同意|反对|违约|停止|开始|继续|暂停|同学|同事|'
                     r'一点(?:钟|半|整|钱|元|公斤|克|分|多)|第一|唯一|之一|同一|一点钟|日期|月初|月底')
REPEATED=re.compile(r'(.{1,7})\1\1')
FILL=re.compile('(?:那个|这个|然后|就是|嗯|呃|啊|呀|哦|欸|好|对|那|咱|嘛|吧|呢|哎|哈|唉|所以|就是说|什么|的话)*')
SEAM=re.compile(r'[\s、，,]*')
HARD=re.compile(r'[。！？；：.!?;:\n]')


@dataclass(frozen=True)
class Claim:
    insert:int
    span:tuple
    word:str
    support:float
    minimum:float
    neighbors:int
    anchors:int
    exact:int
    seen:int
    focused:int
    wide:int
    punctuation:tuple


def protected(text,units,i,word):
    left=text[:units[i-1].end] if i else ''
    right=text[units[i].start:] if i<len(units) else ''
    x,y=clean(left+right),clean(left+word+right)
    if (not word or word in ('可','应','能','会','要','得','想','该','需','得要','可以','应该','也许','能够','需要','想要')
            or not HAN.fullmatch(word) or LITERAL.search(text) or LITERAL.search(y)
            or CRITICAL.findall(x)!=CRITICAL.findall(y) or NOISE.search(y) or REPEATED.search(y)
            or SENSITIVE.search(x) or SENSITIVE.search(y) or UNCERTAIN.search(word)
            or NAME_BEFORE.search(clean(left)[-5:]) or NAME_AFTER.match(clean(right)[:5])
            or NAME_BEFORE.search(word) or NAME_AFTER.search(word)):
        return True
    for unit in units[max(0,i-1):i+1]:
        if unit.number or unit.value in '零〇二三四五六七八九十百千万亿两':
            return True
        if unit.phone==LATIN and 0<i<len(units):
            return True
    return False


def consider(text,units,track,region,observations):
    """Align candidate insertions with one exact CTC slot, never rewrite a surviving unit."""
    x=[z.value.casefold() for z in units]
    orth=track.alphabet
    results=[]
    for i in range(region.left,region.right+1):
        u=region.start+(i-region.left)
        v=region.end-(region.right-i)
        sounds=track.events[u:v]
        if not sounds or len(sounds)>20 or any(e.phone==LATIN for e in sounds):
            continue
        k=len(sounds)
        slots=defaultdict(dict)
        for view_id,(mode,s) in enumerate(observations):
            if (not s or len(s)>280 or LITERAL.search(s) or NOISE.search(s)
                    or not VALID.fullmatch(s)):
                continue
            heard=orth.split(s)
            names=[z.value.casefold() for z in heard]
            for at in range(len(heard)-k+1):
                after=at+k
                piece=heard[at:after]
                if any(e.phone not in w.alternatives for e,w in zip(sounds,piece)):
                    continue
                word=''.join(names[at:after])
                if not HAN.fullmatch(word) or len(word)!=k:
                    continue
                if not HAN.fullmatch(s[piece[0].start:piece[-1].end]):
                    continue
                a=b=0
                while a<min(i,at,7) and x[i-1-a]==names[at-1-a]:
                    a+=1
                while b<min(len(x)-i,len(heard)-after,7) and x[i+b]==names[after+b]:
                    b+=1
                if (not i and at or i==len(x) and after!=len(heard)):
                    continue
                if mode=='whole' and a+b<2:
                    continue
                both=int((i==0 or a>0) and (i==len(x) or b>0))
                if mode=='wide' and a+b<1:
                    continue
                if not a+b and (mode!='tight' or len(names)>k+(2 if k>=4 else 1)):
                    continue
                exact=int(names[:at]+names[after:]==x)
                lp=s[heard[at-1].end:piece[0].start] if a else ''
                rp=s[piece[-1].end:heard[after].start] if b else ''
                rank=(both,a+b,exact,int(bool(a+b)),int(mode!='whole'),int(mode!='tight'),(lp,rp))
                if rank>slots[word].get(view_id,()):
                    slots[word][view_id]=rank
        conf=[e.probability for e in sounds]
        for word,votes in slots.items():
            best=max(votes.values())
            results.append(Claim(i,(u,v),word,sum(conf)/k,min(conf),best[1],sum(v[0] for v in votes.values()),
                sum(v[2] for v in votes.values()),len(votes),sum(v[4] for v in votes.values()),
                sum(v[5] for v in votes.values()),best[6]))
    return results


def render(text,units,claim):
    i=claim.insert
    word=claim.word
    n=len(units)
    a=units[i-1].end if i else 0
    b=units[i].start if i<n else units[-1].end
    seam=text[a:b]
    if not SEAM.fullmatch(seam):
        return text
    lp,rp=claim.punctuation
    def comma(s):
        return '，' if re.search('[，,]',s) else ''
    if i==0:
        join=comma(rp) or ('，' if units[0].phone==LATIN else '')
        middle=word+join
    elif i==n:
        if HARD.search(lp):
            return text
        middle=comma(lp)+word
    elif HARD.search(lp+rp):
        return text
    elif comma(seam):
        middle=word+seam if (comma(rp) and not comma(lp) or word in ('的话','以后','之前','的时候','时','呢')) else seam+word
    else:
        middle=word
    return text[:a]+middle+text[b:]


def false_start(left,word,right):
    """Reject cyclic alignments inside a partial restart of the same phrase."""
    def repeats(w,x):
        if not x or not x.startswith(w[0]):
            return False
        it=iter(x[:len(w)+2])
        return all(q in it for q in w)
    if len(word)<2:
        return False
    for a,b,c in ((left,word,right),(right[::-1],word[::-1],left[::-1])):
        # Alignment can slide over repeated glyphs. Test every equivalent position.
        for i in range(len(b)):
            if repeats(b,c):
                return True
            if not a or a[-1]!=b[-1]:
                break
            a,b,c=a[:-1],a[-1]+b[:-1],b[-1]+c
    return False


def time_span(track,start,end):
    a=moment(track.events[start])
    b=moment(track.events[end-1])
    return [max(0,a//16-180),b//16+210]


def restart(track,units,reg,observations):
    """Mark a repeated fragment even if the first pronunciation is unfinished.

    This never proposes text. Requiring the two copies plus neighboring anchors
    avoids marking a common word heard elsewhere in a long recording.
    """
    k=reg.width-reg.right+reg.left
    if not 2<=k<=6 or reg.right-reg.left>1:
        return
    names=[z.value.casefold() for z in units]
    for pos in range(reg.left,reg.right+1):
        for i in (pos-k,pos):
            if not 0<=i<=len(names)-k:
                continue
            piece=''.join(names[i:i+k])
            if len(piece)!=k or not HAN.fullmatch(piece) or FILL.fullmatch(piece):
                continue
            left=''.join(names[max(0,i-2):i])
            right=''.join(names[i+k:i+k+2])
            if len(left+right)<2 or ('%s%s%s'%(left,piece+piece,right)) in ''.join(names):
                continue
            phrase=left+piece+piece+right
            confirmations=[mode for mode,s in observations if s and phrase in clean(s).casefold()]
            if len(confirmations)>=2 and 'whole' in confirmations:
                return dict(manual=1,restart=1,multi=1,agreement=len(confirmations),
                            reviewMs=time_span(track,reg.start,reg.end))


def decision(track,text,regions,whole,near):
    units=track.alphabet.split(text)
    raw=clean(text)
    before=None
    choices=[]
    suggest=[]
    repeat=None
    for j,reg in enumerate(regions):
        obs=[('whole',s) for s in whole if s and s!=text]
        obs+=[('tight' if width<=1 else 'wide',s) for (idx,width,_,_),s in near if idx==j]
        repeat=repeat or restart(track,units,reg,obs)
        claims=consider(text,units,track,reg,obs)
        for c in claims:
            i=c.insert
            word=c.word
            k=len(word)
            if c.seen<2 or not c.neighbors:
                continue
            out=render(text,units,c)
            if out==text:
                continue
            if before is None:
                before=track.likelihood(text)
            after=track.likelihood(out)
            if after is None or before is None:
                continue
            gain=after-before
            if gain<1.8*k or c.support<.67:
                continue
            confidence=(c.seen,c.anchors,c.neighbors,c.exact,c.support)
            info=dict(added=k,agreement=c.seen,multi=int(k>=2),prefix=int(i==0),tail=int(i==len(units)),
                      ctcGain=round(gain,3),phoneMean=round(c.support,4),phoneMin=round(c.minimum,4),
                      soundFrames=list(c.span),anchors=c.anchors,focused=c.focused,
                      reviewMs=time_span(track,*c.span))
            same=any(word==z.value for z in units[max(0,i-1):i+1])
            # Interleaved partial repeats are typical of a false start:
            # a short subsequence of the longer word on either side is not new information.
            left=''.join(v.value for v in units[max(0,i-k-3):i])
            right=''.join(v.value for v in units[i:i+k+3])
            if false_start(left,word,right):
                continue
            if k==1 and word in '嗯呃哦啊呀哎呐嗯唔额呢嘛':
                continue
            if same or k==1 and (word in raw or c.seen<3 or c.support<.92 or protected(text,units,i,word)):
                continue
            if k>=2 or c.anchors>=2:
                suggest.append((confidence,out,info))
            if not c.wide or protected(text,units,i,word):
                continue
            if (FILL.fullmatch(word) or not word.strip('嗯啊呃好那呀吧哈唉呢的了嘛')
                    or word in raw):
                continue
            # Two English words or several Mandarin syllables can anchor a long,
            # near-certain prefix. Shorter proposals still need more context.
            required=2 if k>=4 and c.minimum>.90 and c.seen>=3 else 3
            if not c.anchors or c.neighbors<min(len(units),required) or c.support<.77 or c.minimum<.38 or gain<2.6*k:
                continue
            if k==1 and (c.seen<4 or not c.exact or c.neighbors<6 or c.minimum<.96 or i==0 or i==len(units)):
                continue
            if k==2 and (c.seen<3 or c.neighbors<4 or c.support<.86):
                continue
            if (i==0 or i==len(units)) and (k<3 or c.seen<3 or c.support<.87 or c.minimum<.56):
                continue
            if not c.focused and (c.exact<2 or c.support<.86):
                continue
            choices.append((confidence,out,info))
    if choices:
        choices.sort(reverse=True,key=lambda z:z[0])
        score,y,info=choices[0]
        if all(out==y or sc[0]+1<score[0] for sc,out,_ in suggest):
            return y,dict(info,accepted=1)
    if suggest:
        _,y,info=max(suggest,key=lambda z:z[0])
        return text,dict(info,manual=1,suggestion=y)
    return text,repeat or dict(disagreement=1)
