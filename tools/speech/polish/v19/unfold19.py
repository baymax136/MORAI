"""Evidence for a multi-syllable word collapsed into a different short word.

Only re-open an unchanged single-speaker draft. Both anchors must be
present in time order on the unmodified recording. Repeated free
decodes supply both characters and location. No dictionary generation.
"""
from dataclasses import dataclass
import re
from statistics import median
import numpy as np

from audio18 import clean,CRITICAL,NOISE,LITERAL,NAME_BEFORE,NAME_AFTER
from choices19 import OPEN,TITLE,PERSON,RISK,POLAR
from quorum19 import SCOPE
from support19 import SENSITIVE
from alignment19 import align
from phase19 import audio_views,PHASES,ORIGINAL
from listen19 import moment
import weakword19

VALUE=re.compile(r'零|〇|一|二|三|四|五|六|七|八|九|十|两|半|千|百|万|亿|多少|几')
OPERATOR=re.compile(r'(?:[我你他她它您咱谁们何几莫未无没不否勿非别除必需可要能该敢准想得愿请让才只就还已肯应会再或若先后都]|'
                    r'同意|批准|禁止|允许|否认|确认|决定|规则|停止|继续|支持|拒绝|重新|立刻|马上|准备|推迟|提前)')
HEAD=re.compile(r'地址|电话|找|请|叫|小|阿|老|某|有位|这位|那位|名字|署名|姓名|姓|名为|叫做|见到|问|联系|领导|负责|'
                r'客户|同事|先生|女士|小姐|师傅|师父|家长|通知|主席|任命|叫他|收件|发给|转给|写给|提到|邀请|听说|说是')
LABEL=re.compile(r'人名|地点|班级|校名|路名|地名|项目名|单位名|账号|纪要|身份证|政府|绰号|昵称|名字|名称|全名|'
                 r'诊断|医疗|金额|交易|操作|账|密码|服用|用药|风险|充值|买卖|过敏|汇款|执行|收款|付款|关机|打开|开启|转发|'
                 r'确认|授权|令牌|发票|别名|同名|对象|名词|专有|写作|读作|写的是|拼作|原音|口误|念成|我没讲|我没有说')
ENTITY=re.compile(r'国|省|市|县|村|镇|乡|协会|政府|集团|公园|车站|路口|大厦|公司|企业|商场|店|学校|大学|小学|医院|法院|银行|酒店|中心|品牌')
WEAK=re.compile(r'呃|嗯|哦|啊|那|这|更改|改成|换成|转告|让|替|决定|开关|发给|来|去')
RISK_WORDS=(SCOPE,RISK,TITLE,LITERAL,NOISE,SENSITIVE,LABEL)
SPEECH=re.compile(r'^[一-鿿]{2,4}$')


@dataclass(frozen=True)
class Site:
    index:int
    offset:int
    phones:tuple
    begin:int
    end:int
    confidence:float
    gap:float


@dataclass(frozen=True)
class Reading:
    site:Site
    old:str
    word:str
    x:str
    y:str
    result:str


def candidates(t,text):
    if (not OPEN.fullmatch(text) or any(m.search(text)for m in RISK_WORDS)
            or weakword19.STAKES.search(text.replace('因为',''))):
        return
    x=clean(text)
    if not 8<=len(x)<=94 or not re.fullmatch('[一-鿿]+',x):
        return
    units,_,pairs=t.hypotheses(text)
    if len(units)!=len(x) or len(pairs)<.68*len(x):
        return
    if getattr(t,'simultaneous',None) is None:
        return
    for (a,b),(c,d) in zip(pairs,pairs[1:]):
        if c!=a+2 or not 3<=d-b<=5 or not 2<=a<=len(x)-5:
            continue
        j=a+1
        left=t.events[b]
        right=t.events[d]
        extra=t.events[b+1:d]
        span=moment(right)//16-moment(left)//16
        if (not 220<=span<=850 or min(left.probability,right.probability)<.36
                or max(z.probability for z in extra)<.45 or min(z.probability for z in extra)<.10):
            continue
        if np.max(t.simultaneous[left.frame:right.frame+1,:2])>.25:
            continue
        old=units[j]
        now=text[old.start-1:old.end+1]
        if (len(now)!=3 or now!=x[a:c+1] or VALUE.search(x[a:c+1]) or
                x.count(x[j-2:j+3])!=1 or weakword19.STAKES.search(x[j-3:j+4]) or PERSON.search(x[:j]) or
                NAME_BEFORE.search(x[:j]) or NAME_AFTER.search(x[j+1:]) or
                HEAD.search(x[max(j-2,0):j]) or
                ENTITY.search(x[a:c+1])):
            continue
        codes=tuple(z.phone for z in extra)
        if any(k in old.alternatives or k in (0,411,left.phone,right.phone) for k in codes):
            continue
        if len(set(codes))!=len(codes):
            continue
        if not 0<old.phone<t.logp.shape[1]:
            continue
        gap=float(np.exp(t.logp[left.frame+1:right.frame,old.phone]).max())
        if not np.isfinite(gap) or gap>=.21:
            continue
        yield Site(j,old.start,codes,moment(left)//16,moment(right)//16,min(z.probability for z in extra),gap)


def alternatives(text,site,readings,alphabet):
    x=clean(text)
    j=site.index
    left,right=x[j-2:j],x[j+1:j+3]
    prior=x[j]
    if not prior or len(readings)!=2:
        return
    choices=[]
    for phrase in readings:
        if not OPEN.fullmatch(phrase) or NOISE.search(phrase):
            return
        s=clean(phrase)
        n=len(site.phones)
        options=[]
        for i in range(2,len(s)-n-1):
            if s[i-2:i]==left and s[i+n:i+n+2]==right:
                word=s[i:i+n]
                if SPEECH.fullmatch(word) and alphabet.phones(word)==site.phones:
                    options.append(word)
        if len(options)!=1 or left+prior+right in s:
            return
        choices.extend(options)
    w=choices[0]
    if w!=choices[1] or w in x[max(0,j-4):j+5] or prior in w:
        return
    y=x[:j]+w+x[j+1:]
    value=text[:site.offset]+w+text[site.offset+1:]
    if clean(value)!=y or prior not in text:
        return
    return Reading(site,prior,w,x,y,value)


def lexical(index,r):
    """Allow only a well-attested expression extending across the repair."""
    word=r.word
    j=r.site.index
    if (any(z.search(r.result)for z in RISK_WORDS) or
            CRITICAL.findall(r.x)!=CRITICAL.findall(r.y) or
            any(z.search(t) for t in (r.old,word) for z in (OPERATOR,WEAK,VALUE,ENTITY,HEAD)) or
            POLAR.search(r.x[j-2:j+3]) or POLAR.search(r.y[j-2:j+len(word)+2]) or
            not 1<len(word)<=4 or r.old in '嗯啊哦呃了这那此是叫姓跟对' or
            re.search(r'(.{1,4})\1',r.y[j-2:j+len(word)+2])):
        return False
    # Preserve lexicalized negatives and modal/number combinations even
    # across the boundary. Titles and contact names were checked earlier.
    if (VALUE.search(r.x[j-2:j+3]) or
            CRITICAL.findall(r.x[j-1:j+2])!=CRITICAL.findall(r.y[j-1:j+len(word)+1])):
        return False
    get=index.words.get
    return any(get(r.y[j-left:j+len(word)+right],0)>=5
               for left,right in ((1,0),(0,1),(2,0),(0,2),(1,1)))


def support(t,r,view):
    """Re-align both flanks on this clock, independently of the other views."""
    a=r.site.index
    b=a+len(r.word)
    y=r.y
    path=dict(align(t.alphabet.split(y),t.events)[0])
    if a-1 not in path or b not in path:
        return
    i,j=path[a-1],path[b]
    if not 2<=j-i<=len(r.word)+1:
        return
    left,right=t.events[i],t.events[j]
    if (min(left.probability,right.probability)<.4 or
            np.max(t.simultaneous[left.frame:right.frame+1,:2])>.20):
        return
    middle=t.phones[i+1:j]
    codes=r.site.phones
    # A reduced initial particle may merge into its predecessor.
    if not (middle==codes or r.word[0] in '的地' and middle==codes[1:]):
        return
    between=t.logp[left.frame+1:right.frame,:]
    voiced=between[:,codes]
    masses=np.exp(voiced.max(axis=0))
    if (np.min(masses)<.10 or masses[-1]<.53 or
            not np.all(np.diff(voiced.argmax(axis=0))>0)):
        return
    old,new=t.likelihood(r.x),t.likelihood(y)
    if old is None or new is None:
        return
    speed,pad,_=view
    return (round((moment(left)-pad)*speed/16),round((moment(right)-pad)*speed/16),
            new-old,float(masses.min()),int(middle==codes))


def bounds(evidence,ms):
    if len(evidence)!=6 or any(q is None for q in evidence):
        return
    rows=np.asarray(evidence)
    if not np.isfinite(rows).all():
        return
    a,b,gain,mass,direct=rows.T
    if (max(np.ptp(a),np.ptp(b))>140 or min(gain)<3.0 or median(gain)<6.0 or
            not direct[0] or min(mass)<.1 or median(mass)<.29 or
            min(a)<630 or max(b)>ms-630):
        return
    l,h=map(lambda x:round(median(x)),(a,b))
    if 235<=h-l<=660:
        return l,h


def independent(r,near,flex):
    """Require free local recognition of the whole phrase on both sides."""
    if len(near)!=len(flex) or len(near)!=12 or not all(isinstance(s,str)for s in near+flex):
        return False
    i=r.site.index
    left,right=r.x[i-2:i],r.x[i+1:i+3]
    needle=left+r.word+right[:1]
    prior=left+r.old+right[:1]
    def count(strings,key):
        return sum(clean(s).count(key)==1 and not NOISE.search(s)for s in strings)
    return bool(count(near[:4],left+r.word)>=2 and count(near[4:8],r.word+right[:1])>=2 and
                count(near[8:],needle)>=2 and count(near+flex,prior)<=2 and
                count(flex,r.word+right[:1])>=8 and count(flex,needle)>=6 and
                count(near+flex,r.word)>=16)


def proof(scores,margin):
    if not scores or len(scores)!=4 or any(len(t)!=6 for t in scores) or margin is None:
        return False
    rows=np.asarray(scores,dtype=float)
    if not np.isfinite(rows).all() or not np.isfinite(margin):
        return False
    positive,quiet,absolute,flank=rows
    return bool(min(positive)>8 and median(positive)>10 and
                max(quiet)<-4. and min(absolute)>1. and median(absolute)>3. and
                min(positive-quiet)>14. and min(flank)>9. and margin>0.)


def corroborating(info,s):
    """A second localization can support only the exact site it requested."""
    if not info.get('manual'):
        return True
    if (not info.get('junctionReview') or info.get('junctionIndex')!=s.index or
            info.get('wholeJoin',2)!=0 or info.get('consistentJoin',4)>1 or
            info.get('localGap',0)<.82 or info.get('initialGap',0)<.75 or
            info.get('alternateGap',0)<.75):
        return False
    a,b=info.get('reviewMs',(1,0))
    return a<s.begin<s.end<b


def recheck(editor,rec,pcm,text,state,result):
    value,info=result
    if (value!=text or any(info.get(k) for k in ('accepted','important','overlap','keepCritical',
            'presence','staleAudio','mismatch','spellingReview','incompleteCheck','hiddenSpeech','keepTerm',
            'weakWord','sameDraft','silent','protected','verbatim','keepFact','keepSpoken'))):
        return result
    t=state['track']
    sites=list(candidates(t,text))
    if len(sites)!=1:
        return result
    s=sites[0]
    if s.confidence<.33 or s.gap>.08 or not corroborating(info,s):
        return result
    from audio18 import review
    p=state.get('packet') or review(rec,pcm,initial=text)
    if p['heard'][0]!=text:
        return result
    r=alternatives(text,s,p['heard'][1:],t.alphabet)
    if not r or not lexical(editor.index,r):
        return result
    peers=state.get('views')
    if not peers:
        clips=list(audio_views(pcm))
        if len(clips)!=5:
            return result
        peers=[t,*editor.shifted(rec.models,clips)]
    if len(peers)!=6:
        return result
    evidence=[support(track,r,plan)for track,plan in zip(peers,(ORIGINAL,*PHASES),strict=True)]
    region=bounds(evidence,len(pcm)//32)
    if not region:
        return result
    lo,hi=region
    from linking19 import pieces
    from compression19 import focus_views
    local=[p for _,p in pieces(pcm,lo,hi)]
    motion=list(focus_views(pcm,lo,hi,(lo+hi)//2))
    if len(set(local+motion))!=24:
        return result
    near=[rec.decode(z)for z in local]
    flex=[rec.decode(z)for z in motion]
    log=dict(info,windows=info.get('windows',0)+len(near)+len(flex))
    if not independent(r,near,flex):
        return text,log
    i=r.site.index
    a,b=r.x[:i],r.x[i+1:]
    scores=editor.attribution(rec.models,pcm,r.x,r.y,lo+38,hi-38,phases=True,neutral=a+b)
    if scores is None:
        return text,log
    # The exact same waveform must also disfavor partial restorations.
    competing=list(dict.fromkeys((r.old,'',r.word[0],r.word[-1],r.word[1:],r.word[:-1],
                                  '就是','这个','那个','嗯','然后')))
    margin=editor.margin(rec.models,pcm,[r.y]+[a+v+b for v in competing if v!=r.word])
    if not proof(scores,margin):
        return text,log
    return r.result,dict(unfoldedWord=1,verifiedWord=1,accepted=1,agreement=2,review=1,
                         detected=1,added=len(r.word)-1,position=i,windows=log['windows'],
                         acousticVotes=len(evidence),maskedDrop=round(min(u-v for u,v in zip(*scores[:2])),3),
                         spokenMargin=round(margin,3),reviewMs=[lo-95,hi+150])


