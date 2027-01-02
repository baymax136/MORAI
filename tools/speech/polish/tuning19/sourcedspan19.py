"""Confirm a local discourse marker or the end of an incomplete question.

Nothing here uses a language completion prompt. Locations come from the
alignment of the original transcript to the original waveform. Even a
perfect pair of full-wave votes is insufficient. The same span must
disappear with a local ablation and survive ablations away from it.
"""
from dataclasses import dataclass
import re
import numpy as np

from audio18 import clean, LITERAL, NOISE, CRITICAL
from retakecheck19 import BARRIERS
from relisten19 import mute
from listen19 import moment
import retake19 as transforms

FORBID=BARRIERS+(
    'isolateMs','listenFor','suggestion','presence','keepTerm','keepCritical','keepArguments','keepFact',
    'speakerConflict','keepHistory','pairedReview','keepContrast','hiddenSpeech','disputedJoin',
    'keepSpoken','changingSpeaker','quoted','keepOriginalSpan','crowded','crossTalk','multipleSpeakers',
    'keepNumber','speakerReview','spokenLanguage','handoff','literal','keepEvidence','isolatedSpeech',
    'keepCompeting','separatedViews','timeReview','polarityCheck','manualOverride','uncertainSpan')
DANGER=re.compile(
    '照录|原声|录音|再说一遍|故意|不要动|保持|原句|原意|不要补|漏掉|照搬|读音|保留|逐个|'
    '纠正|改成|说错|写成|复述|转述|同音|原来是|照着|说的字|姓名|单位名称|当事人|病[人情历]|'
    '用药|手术|处方|治疗|病史|急救|密码|密钥|口令|账号|保密|签字|人命|报警|求救|事故|'
    '申请|证据|证词|说明书|指令|明确要求|授权|律师|退款|收费|订金|定金|付款|成交|账单|'
    '下单|合同|确认|决定|物证|签名|保证|转账|汇款|买入|卖出|诊断|核实|剂量|改口|必须|'
    '验证码|证件|身份证|银行卡|电话号码|联系人|人名|路名|编号|地名|地址|药物|医嘱|公示|'
    '你说|我说|他说|她说|对方说|是否同意|保留|台词|客户|交易|货款|拒绝|承担|指控|控诉|签收')
CLOSE=re.compile(r'别|没有|否|非|不是|算了|任何|不|把我|只要|另|未|应该|肯定|似乎|[谁勿莫无钱元岁个两三四五六七八九十百千万]')
QUESTION=re.compile(r'(?:什么|哪些|哪种|哪类|哪方面的|有什么样的)$')
NOUN=re.compile(r'地方|情况|办法|方法|原因|问题|作用|方式|建议|意见|特点|内容|位置|效果|条件|要求|好处|影响|环节|区别|目的|理由|感受|方面|关系')
SUBJECT=re.compile(r'(?:的话|时候|方面|角度|接着|首先|其次|最后|比如|比方|也许|意思|重点|原则|建议|原因|区别|情况|做法|问题|特点|办法|方法|作用|任务|关键|目的|结果|观点|想法|理解|接下来|第一步|举例来说|比如说|举个例子)$')
LINKERS=('就是','然后','比如','例如','其实')
TEXT=re.compile('[一-鿿 ，,。！？!?]+')
SUPPORT=(transforms.LOCAL,transforms.SHORT,transforms.UP,transforms.HIGH)
EDGE=(transforms.LOCAL,transforms.SHORT,transforms.HIGH,transforms.BASS)


@dataclass(frozen=True)
class Source:
    offset:int
    cut:int
    word:str
    start:int
    end:int
    tail:bool


def quiet(track,a,b):
    region=track.simultaneous[max(0,a-2):b+3,:2]
    return region.size and np.isfinite(region).all() and float(region.max())<.07


def speech(pcm,a,b):
    if not (180<=b-a<=870 and 640<=a and b<=len(pcm)//32):
        return False
    x=np.frombuffer(pcm,'<i2').astype('f')
    rms=np.sqrt(np.mean(x[:len(x)//320*320].reshape(-1,320)**2,axis=1))
    anchor=max(1.,float(np.quantile(rms,.85)))
    span=rms[a//20:b//20]
    return (anchor>=30 and len(span)>=8 and float(span.max())>.13*anchor
            and int((span>max(10.,.05*anchor)).sum())>=4)


def between(track,pcm,text,x,units,hole):
    if (hole.a!=hole.b or hole.missing!=2 or min(hole.before,hole.after)<2
            or not 3<=hole.a<=len(units)-3):
        return
    j=hole.a
    # Insert to the right of a pause. Do not move a sentence boundary.
    cut=units[j].start
    if text[units[j-1].end:cut]not in ('','，',',') or not SUBJECT.search(x[:j]):
        return
    if CLOSE.search(x[j-2:j+3]) or x.count(x[j-2:j+2])!=1:
        return
    pair=track.events[hole.u:hole.v]
    lead=track.events[hole.u-1]
    tail=track.events[hole.v]
    if (min(lead.probability,tail.probability)<.83 or min(v.probability for v in pair)<.43
            or not 4<=tail.frame-lead.frame<=11 or not 1<=pair[1].frame-pair[0].frame<=4
            or not quiet(track,lead.frame,tail.frame)):
        return
    spoken=tuple(e.phone for e in pair)
    options=[w for w in LINKERS if track.alphabet.phones(w)==spoken]
    if len(options)!=1:
        return
    word=options[0]
    if (word in x[max(0,j-6):j+6] or word[0]==x[j-1] or word[-1]==x[j]
            or any(w in x[j:j+3] for w in LINKERS)):
        return
    a,b=moment(pair[0])//16-70,moment(pair[1])//16+110
    if (b+940>len(pcm)//32 or a<820 or not speech(pcm,a,b)):
        return
    # Both new phones must align in the expanded path with the same neighbours.
    expanded=text[:cut]+word+text[cut:]
    path=dict(track.hypotheses(expanded)[2])
    if any(path.get(j+d)!=hole.u+d for d in range(-2,4)):
        return
    return Source(j,cut,word,a,b,False)


def last(track,pcm,text,x,units,heard,info):
    if (not info.get('gapReview') or not info.get('manual') or info.get('gapMulti')!=2
            or info.get('gapAgreement',0)<4 or info.get('gapScore',0)<.85
            or not QUESTION.search(x) or not text.endswith(('？','?'))
            or len(x)>50 or re.search(r'[？?。！!]',text[:-1])
            or CLOSE.search(x[-6:])):
        return
    y,z=map(clean,heard)
    word=y[len(x):]
    if (y!=z or not y.startswith(x) or not NOUN.fullmatch(word) or word in x
            or y.count(x[-2:]+word)!=1):
        return
    j=len(x)
    if j<5:
        return
    events=track.events
    n=len(events)
    path=dict(track.hypotheses(text)[2])
    lead=path.get(j-1,-1)
    if (lead<2 or not 1<=n-lead-1<=2 or path.get(j-2)!=lead-1
            or min(e.probability for e in events[lead-1:lead+1])<.78):
        return
    prior=events[lead]
    first=events[lead+1]
    phones=track.alphabet.phones(word)
    if (len(phones)!=2 or min(phones)<=0 or first.phone!=phones[0] or first.probability<.50
            or not 1<=first.frame-prior.frame<=5 or not quiet(track,prior.frame,len(track.logp))):
        return
    if lead+2<n and events[-1].phone!=phones[1]:
        return
    recent=track.logp[first.frame+1:first.frame+7,phones[1]]
    if not len(recent) or float(np.exp(recent.max()))<.045:
        return
    left,right=moment(first)//16-70,len(pcm)//32
    start,end=info.get('reviewMs') or (-1,-1)
    if start>left or abs(end-right)>50 or left<1350 or not speech(pcm,left,right):
        return
    low,high=track.likelihood(x),track.likelihood(y)
    if low is None or high is None or not np.isfinite([low,high]).all() or high-low<-.8:
        return
    return Source(j,units[-1].end,word,left,right,True)


def locate(text,obs,info):
    if (not obs or not info.get('review') or not info.get('detected') or not info.get('possibleMulti')
            or any(info.get(k) for k in FORBID) or any(v and 'fallback'in k.lower() for k,v in info.items())
            or not isinstance(text,str) or not 7<=len(text)<=100 or not TEXT.fullmatch(text)
            or any(k.search(text) for k in (DANGER,NOISE,LITERAL))):
        return
    t,pcm,packet=obs.get('track'),obs.get('pcm'),obs.get('packet')
    if (t is None or getattr(t,'simultaneous',None)is None or type(pcm)is not bytes
            or not 1580<=len(pcm)//32<=16400 or not packet):
        return
    from audio19 import validate_packet
    if not validate_packet(packet,pcm) or packet['heard'][0]!=text:
        return
    x=clean(text)
    units,holes,pairs=t.hypotheses(text)
    if not 6<=len(x)==len(units)<=90:
        return
    if info.get('manual') or info.get('reviewMs'):
        p=last(t,pcm,text,x,units,packet['heard'][1:],info)
    else:
        options=[v for h in holes if (v:=between(t,pcm,text,x,units,h)) is not None]
        p=options[0] if len(options)==1 else None
    if p:
        expanded=text[:p.cut]+p.word+text[p.cut:]
        if clean(expanded)!=x[:p.offset]+p.word+x[p.offset:] or CRITICAL.findall(text)!=CRITICAL.findall(expanded):
            return
        return p


def confirm(rec,pcm,x,source):
    w=source.word
    a,b=source.start,source.end
    k=source.offset
    near=x[k-2:k]+w+x[k:k+2]
    removed=x[k-2:k]+x[k:k+2]
    plans=EDGE if source.tail else SUPPORT
    limit=len(pcm)//32
    votes=0
    def read(wave,plan):
        chunk=transforms.render(wave,plan)
        return clean(rec.mandarin(chunk)) if chunk else ''
    def found(result):
        return result.count(near)==1 and (not source.tail or result.endswith(near))
    # Require stable placement under both an altered duration and a
    # different context. Stop when the remaining probes cannot win.
    # A clipped last word lacks following speech. Supply a longer left window.
    margins=(950,1450) if source.tail else (580,1150)
    for margin in margins:
        chunk=pcm[max(0,a-margin)*32:min(limit,b+margin)*32]
        count=0
        for i,plan in enumerate(plans):
            result=read(chunk,plan)
            if found(result):
                count+=1
                if count>=2:
                    break
            if count+len(plans)-i-1<2:
                return
        if count<2:
            return
        votes+=count
    tiny=0
    if not source.tail:
        clip=pcm[(a-70)*32:(b+30)*32]
        for plan in (transforms.LOCAL,transforms.HIGH,transforms.SHORT):
            if read(clip,plan)==w:
                tiny+=1
            if tiny>=2:
                break
        if tiny<2:
            return
    # Muting the disputed passage must recover the short form, with
    # neighbours still present. Match equal-duration preceding and
    # displaced gaps to reject pure silence or a bad crop boundary.
    span=b-a
    origin=max(span,a-max(630,span))
    control=40 if source.tail else b+510
    if origin+280>a or min(origin,control)<0 or max(control+span,origin)>limit:
        return
    mask=mute(pcm,a,b)
    p1=transforms.LOCAL if source.tail else transforms.UP
    p2=transforms.SHORT if source.tail else transforms.BASS
    for plan in (p1,p2):
        result=read(mask,plan)
        if near in result or removed not in result or source.tail and result!=x:
            return
    for start in (origin-span,control):
        if not any(found(read(mute(pcm,start,start+span),plan)) for plan in (p1,p2)):
            return
    return dict(anchoredViews=votes,isolatedViews=tiny,maskedViews=2,shiftControls=2)


def review(rec,text,obs,info):
    if not hasattr(rec,'mandarin'):
        return
    p=locate(text,obs,info)
    if not p:
        return
    proof=confirm(rec,obs['pcm'],clean(text),p)
    if not proof:
        return
    result=text[:p.cut]+p.word+text[p.cut:]
    return result,dict(proof,review=1,detected=1,possibleMulti=1,accepted=1,acousticRecovery=1,
        added=len(p.word),position=p.offset,tail=int(p.tail),confirmedSource=1,
        reviewMs=[max(0,p.start-180),min(len(obs['pcm'])//32,p.end+200)])

