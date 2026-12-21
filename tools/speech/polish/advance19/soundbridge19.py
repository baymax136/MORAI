"""Short discourse markers and compressed multi-character joins.

Time intervals come only from CTC anchors, never from a candidate,
a reference transcript or a prior turn. A repeatable acoustic decision
requires both positive listening and matched negative controls.
"""
from dataclasses import dataclass
import re
import numpy as np
import retake19 as view
from retakecheck19 import BARRIERS,NOISE,LITERAL
from audio18 import review as reread, clean
from listen19 import moment
from relisten19 import mute

# A function word may be hard to segment in fast connected speech.
# The decoder supplies the entire candidate before these restrictions.
LINK=re.compile(r'就是|就是那个|就是说|这个|那个|那么|这样|那样|比如|比如说|然后|接着|接下来|相当于|'
                r'的话|完了|之后|后面|还有|而且|另外|一些|一下|一会儿|嗯嗯|知道|你知道|确实|其实')
LIGHT=re.compile('嗯|哎|唉|呃|啊|哈|呀|哇|哟|嘛|吧|呢|咋|呀|哦|了|把|这|那|这个|就是|然后')
EDGE=re.compile(r'然后|那么|这个|那个|那就|比如说|比如|接下来|之后|实际上|其实|完了|再一个|还有|再说|我觉得|我想|我说|第[一二三四五六七八九十]个?')
SYMBOL=re.compile(r'[一-鿿，,。！？?!、 ]+')
UNSAFE=re.compile(r'不是不|保密|口令|密码|收款|付款|药物|剂量|病情|审理|声明|法庭|原话|签字|合同|'
                  r'授权|答应|处方|协议|账号|医疗|诊断|用药|开票|发票|地址|人名|名字|保留|按原|代表|不改|'
                  r'必须|禁止|核实|撤回|送给|转给|交给|发给|寄给|转账|保密|重写|说错|不对|改成|还没决定|证词')
PAYMENT=re.compile(r'转账|付钱|扣款|支付|百元|万元|亿元|借钱|报销|开户|定金|金额|银行卡|[一二三四五六七八九十百千万亿块]钱|还款|费用|现金')
SCOPE=re.compile(r'不准|不要|没[有法]|未[做经]|不能|不许|不得|别[去动]|拒绝|[零两三四五六七八九十百千万亿]|哪里|哪一|要不要|是不是')
HOLD=BARRIERS+('pairedReview','keepSpokenLiteral','recordOnly','keepHistory','keepContrast','keepProperName',
               'keepCompeting','keepCritical','keepOriginalSpan','keepLiteral','manualTime','crossTalk','crowded')


@dataclass(frozen=True)
class Interval:
    i:int
    j:int
    start:int
    stop:int
    quality:float
    side:float
    peaks:tuple


def eligible(text,info):
    return (isinstance(text,str) and 6<=len(text)<=95 and SYMBOL.fullmatch(text)
            and not any(info.get(k)for k in HOLD if k!='junctionReview')
            and not any(v and 'fallback' in k.lower() for k,v in info.items())
            and not any(rx.search(text) for rx in (UNSAFE,NOISE,LITERAL,PAYMENT)))


def intervals(track,text,pcm,full=False):
    if (track is None or not track.events or getattr(track,'simultaneous',None) is None
            or not 1200<=len(pcm)//32<=17000):return
    x=clean(text)
    if not 6<=len(x)<=85:return
    units,_,path=track.hypotheses(text)
    strength=len(path)/len(x)
    if len(units)!=len(x) or strength<.71:return
    ev=track.events
    signal=None
    for h,(a,l) in enumerate(path):
        i=a+1
        if i<2 or i>len(x)-2:continue
        if ev[l].probability<.44:continue
        for j,r in path[h+1:h+3]:
            if j-i>1 or j>len(x)-2 or r-l>5:continue
            if ev[r].probability<.46:continue
            if i<j and not LIGHT.fullmatch(x[i:j]):continue
            start,stop=moment(ev[l])//16,moment(ev[r])//16
            duration=stop-start
            if not 205<=duration<=1150 or stop>len(pcm)//32:continue
            peaks=tuple(ev[l+1:r])
            if i<j:
                if len(peaks)<1 or duration<260:continue
                if not full and max(p.probability for p in peaks)<.47:continue
            elif not peaks:
                # An entire join can fall between adjacent CTC events.
                # Only consider fast, short phrases with a discourse break.
                if not full and (len(x)>24 or len(x)*1000/(len(pcm)//32)<4.2
                                 or not EDGE.search(x[max(0,i-6):i]) or not 235<=duration<=640
                                 or min(ev[l].probability,ev[r].probability)<.74):continue
            elif not full and max(p.probability for p in peaks)<.23:continue
            region=track.simultaneous[max(0,start//80-1):min(len(track.simultaneous),stop//80+2),:2]
            if not len(region) or not np.isfinite(region).all():continue
            side=float(np.max(region))
            if side>.18:continue
            if signal is None:
                data=np.frombuffer(pcm,dtype='<i2').astype('f')
                rms=np.sqrt((data[:len(data)//320*320].reshape(-1,320)**2).mean(axis=1))
                level=np.quantile(rms,.87)
                if level<22:return
                signal=rms/level
            energy=signal[(start+45)//20:(stop-40)//20]
            if len(energy)<5 or np.median(energy)<.16 or (energy>.09).mean()<.52:continue
            yield Interval(i,j,start,stop,strength,side,peaks)

def anchors(x,zone,s,word):
    i,j=zone.i,zone.j
    return x[i-2:i]+word+x[j:j+2] in s


def connect(x,p,read):
    """One unambiguous replacement inside a pair of matching neighbours."""
    i,j=p.i,p.j
    if not 2<=i<=j<=len(x)-2:return
    a=x[max(0,i-4):i]
    b=x[j:j+4]
    if (read.count(a)!=1 or read.count(b)!=1 or x.count(a)!=1 or x.count(b)!=1):return
    left=read.index(a)+len(a)
    right=read.index(b)
    if not 2<=right-left<=5:return
    part=read[left:right]
    if part in x or not LINK.fullmatch(part) or len(part)<=j-i:return
    # Sliding a deletion through a repeated character is ambiguous.
    if a[-1]==part[-1] or b[0]==part[0]:return
    return part


def surface(track,x,text,p,word):
    units=track.alphabet.split(text)
    if len(units)!=len(x):return
    i,j=p.i,p.j
    left=units[i].start
    right=units[j-1].end if j>i else left
    if right-left!=j-i or re.search(r'[。！？!?、]',text[units[i-1].end:units[j].start]):return
    proposed=text[:left]+word+text[right:]
    if clean(proposed)!=x[:i]+word+x[j:]:return
    # Don't let the new evidence alter an independent number or negation.
    for pattern in (r'[零一二三四五六七八九十百千万亿两]+',r'[未非否没无不勿]',r'你|我|他|她|它|咱|您'):
        a=re.findall(pattern,text)
        b=re.findall(pattern,proposed)
        if a!=b:return
    return proposed


def authorized(track,text,p,word):
    """Function and location, not acoustic spelling alone, decide eligibility."""
    i,j=p.i,p.j
    x=clean(text)
    old=x[i:j]
    pre,post=x[:i],x[j:]
    if p.quality<.78 or p.side>.10 or post.startswith(('吧','吗','哦','啊','的','就','也','不','我说','他说')):return
    if re.search(r'[无没未不勿否非]|别人|还没|百分之|多少个|的是不是',old):return
    if re.search(r'(?:改|记|写|读|说|删|念|重说|重复|应该是|换成|还有|再说|不要|不是|别|不说|到底|究竟|要不|如果|只要|要是)$',pre):return
    phones=track.alphabet.phones(word)
    if len(phones)!=len(word):return
    hits=[max([q.probability for q in p.peaks if q.phone==tone] or [0.])for tone in phones]
    duration=p.stop-p.start
    if not old:
        if (word in ('就是','就是说','这个','那个','那么','然后','接着','接下来','比如','比如说','还有','而且')
                and EDGE.search(pre[-6:]) and not SCOPE.search(pre[-3:]+post[:3])
                and not re.search('不是|未必|其实是|不是说|会不会|[？?]',text)
                and not re.search('如果|要是|也许|不一定|听说|好像|可能|假如|应该|不能|不准',text)
                and 220<=duration<=760 and duration>=105*len(word)
                and not (word in ('这个','那个') and not p.peaks)):
            return 'connective'
        if (word in ('就是','就是说','这个','那个','那么','然后','接着','比如说','其实')
                and max(hits)>.60 and p.quality>=.87 and not SCOPE.search(pre[-4:]+post[:4])
                and not re.search(r'会不会|[？?]|可能|假设|好像|如果|听说|要么|要不',text)):
            return 'pause'
        return
    # Never replace a predicate, content noun, number, person, or modal
    # just because it appears less likely than the second reading.
    if (word=='知道' and old in ('咋','哈','呃','嘛') and len(hits)==2
            and min(hits)>.41 and max(hits)>.57 and p.quality>=.87
            and re.search(r'你也?是|你也?应该|我也?是|他也?是|大家都',pre[-6:])
            and not re.match(r'回事|回事儿|样|办|了|弄|说|想|做|子|啦|看|走|么',post)
            and not re.search(r'怎么|为何|为啥|为什么|不清楚|不想|不一定|谁说|咋回事|不知道',text)):
        return 'predicate'
    if (word=='的话' and old in ('哈','啊','呀') and hits[-1]>.87
            and p.quality>=.9 and re.search(r'时候|晚上|中午|白天|早上|周末|期间|上午|下午|夜里|那会儿|每次|那时|当时|明天|明年|今年|夏天|冬天|假期|下班后|上班前',pre[-5:])
            and not re.search('哈哈|啊哈|[？?]|是不是|要是|假如|如果|我说|他说|你说|她说',text)):
        return 'timeClause'
    if (word in ('完了','然后','接着','之后') and old in ('把','呃','哈','啊','呢')
            and max(hits)>.59 and p.quality>=.86 and 300<=duration<=940
            and max([t.probability for t in p.peaks if t.phone not in phones] or [0.])<.37
            and re.match(r'(?:统计|合并|整理|收集|排查|计算|检查|导出|标注|打印|算|写|记|报|找|存|理|说|收|做|拿|看|放|打|贴|输|交|列|调|画|选|分|弄|摆|移|搬)(?:出来|下来|上去|下去|好了|起来|进去|上来|到一[起块]|好以后|完以后)',post)
            and not re.search(r'如果|那就|一起把|拿把|扫把|怎么办|请把|记得把|已经|尚未|完蛋|[？?]',text)
            and not re.match(r'.{1,5}(?:的|了的|以后再)[一-鿿]',post)):
        unit=track.alphabet.split(text)[i]
        if unit.start and text[unit.start-1] in '，,':
            return 'sequence'

PLANS=(view.LOCAL,view.SHORT,view.RELAX,view.UP,view.HIGH,view.BASS)
LONG=(view.GAIN,view.SLOW,view.EDGE,view.DOWN)
CROPS=((580,view.LOCAL),(1050,view.RELAX),(1320,view.SLOW),(770,view.SHORT),
       (450,view.UP),(1560,view.GAIN),(890,view.HIGH),(690,view.MILD))
WIDE=((1700,view.RELAX),(2200,view.DOWN),(2400,view.LOCAL),(3100,view.HIGH),
      (1250,view.MILD),(1950,view.UP),(1800,view.SHORT),(3780,view.BASS))


def proof(rec,pcm,x,p,word,kind):
    """Require context-preserving local reads and matched negative controls.

    Pitch-preserving and re-pitched reads test stability, not statistical
    independence. A control reuses the SAME view that supplied the word.
    """
    votes=[]
    literal=0
    for plan in PLANS+(LONG if p.peaks else ()):
        sample=view.render(pcm,plan)
        if not sample:return
        y=clean(rec.mandarin(sample))
        if anchors(x,p,y,word):
            votes.append(plan)
            literal+=int(y==x[:p.i]+word+x[p.j:])
        if len(votes)>=6 or (not p.peaks and len(votes)>=3):break
    floor=3 if not p.peaks else 5
    if len(votes)<floor or len({a[2]for a in votes})<2:return
    if not p.peaks and literal<2:return
    if p.peaks and literal<2 and kind!='sequence':return
    local=set()
    corroboration=set()
    crops=CROPS+(WIDE if len(pcm)>32000*4 else ())
    for margin,plan in crops:
        left=max(0,p.start-margin)
        right=min(len(pcm)//32,p.stop+margin)
        raw=pcm[left*32:right*32]
        if raw==pcm or (left,right) in local:continue
        variant=view.render(raw,plan)
        if not variant:continue
        y=clean(rec.mandarin(variant))
        if anchors(x,p,y,word):
            local.add((left,right))
        elif not p.peaks and x[p.i-3:p.i]+word in y and len(y)>=6:
            corroboration.add((left,right))
        if len(local)>=2:break
    if not local:return
    if len(local)<2 and not (kind=='connective' and not p.peaks and len(corroboration-local)>=2):return
    a=p.start+30
    b=p.stop-60
    if b-a<120:return
    negative=mute(pcm,a,b)
    checked=[];offset=0
    for plan in votes:
        if plan[2] in checked:continue
        clip=view.render(negative,plan)
        if not clip:return
        erased=clean(rec.mandarin(clip))
        if word in erased or len(erased)<max(4,len(x)*.65):return
        checked.append(plan[2])
        if len(checked)==2:break
    if len(checked)!=2:return
    # Away from the claimed region a small disturbance should leave the
    # phrase recognizable. A phrase with no CTC peaks has stricter whole
    # and local context constraints followed by a matched speed control.
    width=min(150,b-a)
    for lo,hi in ((a-width,a),(b,b+width)):
        if lo<0 or hi>len(pcm)//32:continue
        other=mute(pcm,lo,hi)
        for plan in votes[:3]:
            variant=view.render(other,plan)
            if variant and word in clean(rec.mandarin(variant)):
                offset+=1
                break
        if offset:break
    if not offset:
        # Use a separate, non-adjacent region of equal duration. Do not
        # mistake a masked boundary phone for an independent negative.
        for lo,hi in ((a-3*width,a-2*width),(b+2*width,b+3*width)):
            if lo<0 or hi>len(pcm)//32:continue
            other=mute(pcm,lo,hi)
            for plan in votes[:2]:
                variant=view.render(other,plan)
                if variant and word in clean(rec.mandarin(variant)):
                    offset+=1
                    break
            if offset:break
    if not offset:return
    return dict(wholeViews=len(votes),exactViews=literal,localChecks=len(local),
                boundaryChecks=len(corroboration-local),mutedChecks=len(checked),flankChecks=offset)


# Exclude an impossible operation before re-running the recognizer.
# These are the same conditions as the final decision, with no access
# to additional decodes. This keeps paired replay and live work equal.
END_CUE=re.compile('(?:'+EDGE.pattern+')$')
FRAME=re.compile(r'(?:然后|就是|那个|这个|另外|其次|还有|再一个|接着|再加上|(?:第[一二三四五六七八九十])(?:个|点|项|方面)?|比如说|接下来|先说|我想说|其实|我觉得|我认为|还有一个|还有一点|最后一点)$')
POSSIBLE=('就是','就是说','这个','那个','那么','然后','接着','接下来','比如','比如说','还有','而且','其实')


def opportunity(track,text,x,p,open_review,full):
    if p.side>.1 or p.quality<.78:return False
    old=x[p.i:p.j]
    if old:
        if old not in ('哈','啊','呀','呃','呢','咋','嘛','把'):return False
        for sample in (('知道',) if old in ('咋','嘛') else ('知道','的话','完了','之后')):
            if authorized(track,text,p,sample):return True
        return False
    before=x[:p.i]
    if not full and not open_review:
        if not p.peaks:
            if (not FRAME.search(before) or p.stop-p.start>485 or len(x)>19
                    or len(before)<3 or len(x)-p.j<3 or p.side>.048 or p.quality>.97):return False
        elif not (END_CUE.search(before) and max(a.probability for a in p.peaks)>.64):
            return False
    return any(authorized(track,text,p,sample) for sample in POSSIBLE if sample not in x)

def decide(track,text,pcm,info,full=False):
    if not eligible(text,info):return []
    if info.get('manual') and not (info.get('junctionReview') or info.get('uncertainWord')):return []
    if info.get('disputedJoin') or info.get('presence') or info.get('speakerConflict'):return []
    x=clean(text)
    regions=[]
    for p in intervals(track,text,pcm,full):
        if info.get('manual'):
            old=info.get('reviewMs')
            if not old or not old[0]<=p.start<p.stop<=old[1]:continue
        if opportunity(track,text,x,p,info.get('windows'),full):regions.append(p)
    return regions if len(regions)<=8 else []


def proposals(track,text,regions,heard):
    x=clean(text)
    other=[clean(s) for s in heard[1:]]
    matches=[]
    for p in regions:
        options=[connect(x,p,y) for y in other]
        if not options or not options[0] or len(set(options))!=1:continue
        word=options[0]
        kind=authorized(track,text,p,word)
        if not kind:continue
        value=surface(track,x,text,p,word)
        if value:matches.append((p,word,kind,value))
    return matches


def review(rec,text,state,info,full=False):
    if (not hasattr(rec,'mandarin') or not hasattr(rec,'decode') or not state
            or not state.get('pcm') or state.get('track') is None):return
    pcm=state['pcm']
    track=state['track']
    regions=decide(track,text,pcm,info,full)
    if not regions:return
    packet=state.get('packet')
    if packet is None:
        packet=reread(rec,pcm,initial=text)
        state['packet']=packet
    from audio19 import validate_packet
    if not validate_packet(packet,pcm) or packet['heard'][0]!=text:return
    choices=proposals(track,text,regions,packet['heard'])
    if len(choices)!=1:return
    region,word,kind,value=choices[0]
    x=clean(text)
    score=proof(rec,pcm,x,region,word,kind)
    if not score:return
    audit={k:v for k,v in info.items() if k not in ('manual','uncertainWord','gapReview','junctionReview','dropped',
               'keepSpoken','restart','unfinished','proposed','keepOriginalSpan','keepEvidence','possibleMulti')}
    audit.update(score,accepted=1,review=1,detected=1,possibleMulti=1,voiceCheck=1,
                 acousticRecovery=1,acousticKind=kind,added=len(clean(value))-len(x),
                 sourceWidth=region.j-region.i,targetWidth=len(word),cadenceVerified=1,
                 reviewMs=[max(0,region.start-275),min(len(pcm)//32,region.stop+275)])
    return value,audit

