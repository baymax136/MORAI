"""Verify speech lost at an apparent sentence boundary of a supplied draft.

A block decoder may close a sentence between a verb and its complement.
The draft, three intact waveform readings and a short acoustic path are
the only inputs. Neither the existence nor the size of blocks is assumed.
"""
from collections import defaultdict
from dataclasses import dataclass
from difflib import SequenceMatcher
import re
import numpy as np
from audio18 import clean,GLYPH,NAME_BEFORE,NAME_AFTER,NOISE,HAN
from bridge19 import anchors
from support19 import SENSITIVE,UNCERTAIN,REPEATED
from switchback19 import literal
from listen19 import moment,waveform
from alignment19 import LATIN
from phase19 import PHASES,ORIGINAL,audio_views
from tempo19 import balance
from edges19 import clean_wave

BORDER=re.compile(r'[。？！?!；;][ ]?')
REJOIN=re.compile(r'[。；，,、 ]?[一-鿿]+(?:[，,、 ][一-鿿]+)?[。；，,、 ]?')
HOLD=re.compile('不要|切勿|没有|取消|同意|不同|药|限额|开始|结束|生效|费用|发给|送给|通知|你|我|他|她|它|咱|我们|别人|'
                '金额|余额|款项|利息|底价|价格|费用|收款|转账|退款|欠款|投资|欠费|资金|成本|贷款|借款|交易|现金|工资|优惠|'
                '今年|去年|明年|上月|下月|上周|下周|后天|今晚|昨晚|星期|礼拜|今天|昨天|明早|明晚|早上|晚上|中午|日期|时间|'
                '提前|推迟|完成|关闭|开启|同意|确认|提交|寄往|寄给|写给|账户|收件|概率|建议|限制|安全|剂量|授权|买入|卖出|'
                '谁|多少|可能|只有|仅|之前|之后|决定|改变|否|并非|再也|除非|如果|既然|要是|假如|才能|必须|一定|'
                '要不要|然后再|能不能|直接|为什么|请问|医院|住址|地址|姓[氏名]|小[一-鿿]|需要|应该|说错|改成|收到|同学|'
                r'都要|不用|[没无不别未勿否]|[〇零壹贰一二三四五六七八九十百千万亿两几\d%％]')
LOCK=re.compile('原话|逐字|照抄|照录|照读|照写|照原|原封|按原文|如实记录|一字不[动改差]|只做记录|保持原样|'
                '不要润色|不要改写|别替我改|不做修改|别改|开关|口误|改口|说反|转账|同音|读音|拼音|人名|代号|身份证|'
                '用户名|地名|店名|公司名|地址|叫做|姓氏|写成|刚才说|刚才讲|怎么写|怎么读|叫什么|原来是|我的意思是')
DIRECT=re.compile('请|帮我|麻烦|马上|立刻|立即|通知|下发|授权|指令|命令|禁止|不准|指示|取消|操作|不许|批量|脚本|程序|'
                  '文件|系统|终端|命令行|输入|按键|参数|现在就|你|给我|别|勿|自动|删|付款|收款|转给|确定|确认')
NOISE_ONLY=re.compile('(?:嗯|呃|那个|这个|就是|的话|什么|对对|是是|好好|啊|哦|哎|哈|唔|噢|呀|咦|嘛|了)*')
RESTORE=re.compile('^(?:然后|接着|再说|于是|还有|同时|而且|所以|最后|其实|反正)')


def permitted(text):
    from polish19 import LITERAL as verbatim
    if verbatim.search(text) or not 8<=len(text)<=156 or LOCK.search(text) or SENSITIVE.search(text) or NOISE.search(text):
        return False
    # A procedural narrative may contain an embedded nominal use of 执行.
    # Leave standalone actions, explicit requests, literal passages and any
    # nearby quote protected, even with unanimous later views.
    scrub=text
    if '执行' in text:
        if DIRECT.search(text) or re.search('[0-9Ａ-Ｚａ-ｚA-Za-z]',text):
            return False
        scrub=re.sub(r'(?<=严格[地的])执行(?=[一-鿿]{2,6}的)','',text)
    return not literal(scrub)


@dataclass(frozen=True)
class Gap:
    x:str
    y:str
    out:str
    word:str
    index:int
    left:int
    right:int
    caution:bool
    mixed:bool
    broken:bool


def propose(text,heard,*,local=False):
    if not permitted(text) or len(heard)!=3:
        return
    x=clean(text)
    positions=[m.start() for m in GLYPH.finditer(text)]
    if len(positions)!=len(x) or not 7<=len(x)<=130:
        return
    sources=defaultdict(dict)
    for n,view in enumerate(heard):
        if not view or len(view)>218 or not permitted(view):
            return
        other=clean(view)
        pos=[m.start() for m in GLYPH.finditer(view)]
        matcher=SequenceMatcher(None,x,other,autojunk=False)
        if len(pos)!=len(other) or matcher.ratio()<(.70 if local else .78):
            return
        for kind,i,j,a,b in matcher.get_opcodes():
            if kind!='insert' or not 2<=b-a<=8 or min(i,a,len(x)-j,len(other)-b)<2:
                continue
            word=other[a:b]
            if not HAN.fullmatch(word) or NOISE_ONLY.fullmatch(word) or len(set(word))<2:
                continue
            start,end=positions[i-1]+1,positions[i]
            if not BORDER.fullmatch(text[start:end]) or x.count(x[i-2:i+2])!=1:
                continue
            l=r=0
            while l<min(i,a,12) and x[i-l-1]==other[a-l-1]:
                l+=1
            while r<min(len(x)-j,len(other)-b,12) and x[j+r]==other[b+r]:
                r+=1
            if min(l,r)<1 or l+r<7 or max(l,r)<4:
                continue
            passage=view[pos[a-1]+1:pos[b]]
            if not REJOIN.fullmatch(passage) or clean(passage)!=word:
                continue
            sources[i,word,passage][n]=(l,r)
    for (i,word,passage),views in sources.items():
        if len(views)!=3:
            continue
        l=min(p[0] for p in views.values())
        r=min(p[1] for p in views.values())
        if min(l,r)<1 or l+r<7:
            continue
        y=x[:i]+word+x[i:]
        start,end=positions[i-1]+1,positions[i]
        before,after=x[:i],x[i:]
        join=text[start:end]
        broken=join[0] in '？！?!'
        if broken and (not after.startswith(('的','了','地','得','着','吗','呢')) or re.search('吗|呢|吧|么|谁|哪',before[-3:])):
            continue
        # Only the original boundary may change punctuation. Never edit an
        # already spoken character, or take content from another sentence.
        out=text[:start]+passage+text[end:]
        if (clean(out)!=y or REPEATED.search(y) or not permitted(out)
                or word in before[-len(word):] or word in after[:len(word)]
                or not HAN.fullmatch(before[-1:])):
            continue
        mixed=bool(re.match('[A-Za-z]',after))
        if mixed and not (after[:3].isalpha() and len(word)>=3 and min(l,r)>=4
                          and len(after)>=6 and passage.endswith('。')):
            continue
        repeated=word in before[-9:] or word in after[:9]
        parallel=repeated and word=='一些' and passage.startswith('、') and word in before[-7:-1]
        gloss=HOLD.search(word) or UNCERTAIN.search(word)
        cautious=bool((gloss and not parallel) or anchors(x)!=anchors(y) or
                    NAME_BEFORE.search(before[-5:]) or NAME_AFTER.match(after[:4]) or
                    NAME_BEFORE.search(word) or NAME_AFTER.search(word) or
                    re.search('[零一二三四五六七八九十百千万两亿0-9]',before[-1:]+after[:1]) or
                    re.search('说错|改成|叫做|名叫|姓|找人|联系|签字|通知',before[-8:]) or
                    repeated and not (parallel or RESTORE.fullmatch(word)))
        yield Gap(x,y,out,word,i,l,r,cautious,mixed,broken)


def trace(t,g,plan,ms):
    diff=t.likelihood(g.y)
    basis=t.likelihood(g.x)
    if diff is None or basis is None:
        return
    units,_,path=t.hypotheses(g.y)
    if len(path)<.50*len(units):
        return
    a=next((j for j,u in enumerate(units) if u.start==g.index),None)
    if a is None:
        return
    b=a+len(g.word)
    if not 0<a<b<len(units):
        return
    m=dict(path)
    ev=t.events
    rate,pad,_=plan
    def at(k):
        return min(ms,max(0,round((moment(ev[k])-pad)*rate/16)))
    hits=[m.get(j) for j in range(a,b)]
    heard=[k for k in hits if k is not None]
    contiguous=len(heard)==len(hits) and heard[-1]-heard[0]+1==len(heard)
    prev=next((m[k] for k in range(a-1,max(a-4,-1),-1) if k in m),None)
    nxt=next((m[k] for k in range(b,b+3) if k in m),None)
    q=[ev[j].probability for j in heard]
    if contiguous:
        start=max(0,at(heard[0])-135,at(prev)+16 if prev is not None else 0)
        stop=min(ms,at(heard[-1])+175,at(nxt)-16 if nxt is not None else ms)
    elif g.mixed and len(heard)>=3 and len(heard)>=len(hits)-1 and hits[0] is not None:
        # An English run can be attached to a distant English token. Its
        # endpoint is not a trustworthy right boundary for Mandarin.
        start=max(0,at(heard[0])-135)
        stop=min(ms,at(heard[-1])+175+int(hits[-1] is None)*145)
    elif a-1 in m and b in m:
        start=at(prev)+25
        stop=at(nxt)-25
    else:
        return
    if not 45*len(g.word)<=stop-start<=510*len(g.word)+120:
        return
    if any(e.phone==LATIN and e.probability>.68 and start+60<=at(k)<stop-50 for k,e in enumerate(ev)):
        return
    return dict(start=start,end=stop,gain=diff-basis,match=int(contiguous),
                q=sum(q)/len(g.word),weak=min(q,default=0.),edge=int((a-1 in m)+(b in m)))


def crop(raw,lo,hi):
    signal=np.frombuffer(raw,'<i2')
    for j,(l,r,rate) in enumerate([(1080,1300,1.),(400,420,.95),(1540,1670,1.),
                                    (685,860,1.025),(1910,2100,.94),(570,550,1.)]):
        s=signal[max(0,lo-l)*16:(hi+r)*16]
        if j in (2,3):
            s=balance(s)
        if j==4:
            s=clean_wave(s)
        wave=waveform(s,rate,2880+760*j)
        if wave:
            yield wave


def muted(raw,lo,hi,word,rec):
    """Does the phrase disappear only when its own sound is removed?"""
    from relisten19 import mute
    width=hi-lo
    ms=len(raw)//32
    if not 180<=width<=700 or min(lo,ms-hi)<width+380:
        return 0,0
    support=calls=0
    for offset in (0,-width,width):
        audio=mute(raw,lo+offset,hi+offset)
        waves=list(crop(audio,lo,hi))
        if len(waves)!=6:
            return 0,calls
        hits=sum(word in clean(rec.decode(waves[j])) for j in (0,2,4))
        calls+=3
        if offset==0 and hits:
            return 0,calls
        if offset:
            support+=hits
    return support,calls


def disputed(track,g,ms):
    if not g.caution or min(g.left,g.right)<4:
        return
    units,_,path=track.hypotheses(g.x)
    a=next((k for k,u in enumerate(units) if u.start==g.index),None)
    if not a or len(path)<.65*len(units):
        return
    lo=next((moment(track.events[k])//16 for j,k in reversed(path) if a-3<=j<a),None)
    hi=next((moment(track.events[k])//16 for j,k in path if a<=j<=a+2),None)
    if lo is not None and hi is not None and 140<=hi-lo<=1800:
        return None,dict(review=1,detected=1,possibleMulti=1,agreement=3,boundaryRead=1,multi=1,
                         manual=1,important=1,reviewMs=[max(0,lo-225),min(ms,hi+245)])


def confirm(raw,tracks,g,rec):
    ms=len(raw)//32
    proofs=[trace(t,g,plan,ms) for t,plan in zip(tracks,(ORIGINAL,*PHASES))]
    rows=[z for z in proofs if z]
    if len(rows)<4:
        return disputed(tracks[0],g,ms)
    lo,hi=(int(np.median([x[k] for x in rows])) for k in ('start','end'))
    aligned=[p for p in rows if abs(p['start']-lo)<=180 and abs(p['end']-hi)<=220]
    if len(aligned)<4 or not 95<=hi-lo<=3400:
        return
    stable=[p for p in aligned if p['match'] and p['weak']>=.32 and p['q']>=.64]
    gain=float(np.median([v['gain'] for v in aligned]))
    note=dict(review=1,detected=1,possibleMulti=1,agreement=3,boundaryRead=1,multi=1,
              reviewMs=[max(0,lo-320),min(ms,hi+320)],ctcGain=round(gain,4),boundaryVotes=len(stable))
    if g.caution:
        if gain>=4 and len(stable)>=3:
            return None,dict(note,manual=1,important=1)
        return disputed(tracks[0],g,ms)
    if gain<1.25:
        return
    clips=list(crop(raw,lo,hi))
    if len(set(clips))!=6:
        return
    parts=[clean(rec.decode(clip)) for clip in clips]
    word=g.word
    i=g.index
    near=g.x[i-1]+word+g.x[i]
    wider=g.x[i-min(2,g.left):i]+word+g.x[i:i+min(2,g.right)]
    core=sum(s.count(word)==1 or s.count(near)==1 for s in parts)
    full=sum(s.count(near)==1 for s in parts)
    broad=sum(s.count(wider)==1 for s in parts)
    note.update(windows=len(clips),localVotes=core,joinedPhrase=full,joinedContext=broad)
    if g.mixed:
        local=g.x[i-2:i]+word
        # The first English glyph can switch case at a new sentence.
        match=sum(local in s and re.search(re.escape(word)+'[A-Za-z]',s) is not None for s in parts)
        if (len(stable)>=2 and gain>=10 and core==6 and match>=3 and
                sum(local in s for s in parts)>=5 and min(g.left,g.right)>=5):
            return g.out,dict(note,accepted=1,added=len(word),languageBoundary=1)
    elif not g.broken and len(stable)>=4 and gain>=max(5.5,2.6*len(word)):
        if (core>=5 and full>=4 and broad>=2 and min(g.left,g.right)>=2
                and sum(t['edge']>=1 for t in stable)>=4):
            return g.out,dict(note,accepted=1,added=len(word))
    if (not g.mixed and core==full==broad==6 and min(g.left,g.right)>=5 and
            gain>=1.65 and min(p['edge'] for p in aligned)==2 and len(aligned)>=5 and
            sum(p['gain']>1 for p in aligned)>=5 and len(word)>=2 and word not in g.x):
        contrast,calls=muted(raw,lo,hi,word,rec)
        note['windows']+=calls
        if contrast>=5:
            return g.out,dict(note,accepted=1,added=len(word),muteControls=contrast)
    if core>=4 and full>=2:
        return None,dict(note,manual=1)
    return


def check(editor,text,raw,rec,heard,listener=None):
    options=list(propose(text,heard))
    if len(options)!=1:
        return
    g=options[0]
    pcm=list(audio_views(raw))
    if len(pcm)!=len(PHASES):
        return
    primary=listener(raw) if listener is not None else editor.acoustic(rec.models,raw)
    result=confirm(raw,[primary,*editor.shifted(rec.models,pcm)],g,rec)
    if result:
        answer,summary=result
        return answer or text,summary

