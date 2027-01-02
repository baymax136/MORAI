"""Detect reductions in natural, unmodified Mandarin ASR output.

The input to the two temporal heads is a sequence of audio/draft features.
An insert must move the next-token clock while preserving its trailing
anchor. A subsequent *unprompted* local reread has to reproduce the word
at the very same position. Counterfactual masks test whether the selected
word needs this part of the audio. No target sentence, reference timing,
recording name, predicted missing length or location is used.
"""
from dataclasses import dataclass
import re
import numpy as np
from audio18 import clean,CRITICAL,NOISE,LITERAL
from choices19 import RISK,OPEN,TITLE
from support19 import SENSITIVE
from agreement19 import LIMIT
from quorum19 import SCOPE
from timehead19 import predict
from timechoice19 import insert,rows,estimate
from timing19 import collect,HAN
from clockwave19 import focus,paths,listen,compare

# The only eligible singletons are function words. Person, owner, quantity,
# modality, time, negation and contrast edits are not authorized.
LINK=re.compile(r'然后|比如|例如|这[些个样种]|那[些个样种]|还有|就是|一下|的话|时候|一些|另外')
FUNCTION=re.compile('[这那的是了跟和得]')
META=re.compile('名字|称为|原来是|谁说|刚才说|据说|显示器|拼写|讨论一下|发给|交给|由谁|说的|录音|发言|主持人|写作|地名|人名|牌子|药|毒|医嘱|费用|金额|税|密码|借贷|地址|账|协议|保证金|进账|货款|房价|涉及钱|存款|买单|汇率|欠款|买入|卖出|投票|主张|承认|授权|代理|责任|谣言|主治|收到命令|命令|有意|保密|故意|医生|伤害|打人|控告')
DANGER=re.compile(r'你|我|咱|他|她|它|谁|自己|您|们|本人|有权|没有|其中|每个|全部|任何|某|代表|都是|'
                  r'不|别|非|无|没|勿|莫|未|一|几|两|是否|钱|至少|少于|超过|个|几点|第|'
                  r'最|很|再|又|会|得|是|就|能|可|应该|只|好像|换|觉得|依然|其次|已经|还有|一直|应该|最后|如果|才|'
                  r'愿意|期望|之前|之后|过去|当时|时间|必须|务必|多少|还要|命令|刚|终于|因为|所以|但是|'
                  r'只要|只能|或者|地方|有|而且|现在|可能|大概|还有|肯定|需要|打算|成了|已经|更|反对|真|假|'
                  r'年来|多少|[省市县区路街镇号村校院局站园厂科所部队年月日时分秒点周名元块斤吨车楼堂场]')
SUBJECT=re.compile('你|我|咱|他|她|它|谁|您|们|某|大家|个人|自己|对方|本人')
SCOPE_NEAR=re.compile('不|没|未|否|勿|无|莫|已|须|另|转|买|卖|给|昨|明|才|将|改[成为]|记得|刚说|反而|但是|原来|要么|如果|禁止|两个|需要|只要|除非|否则|得先|或者|应当|其实|同意|立刻|公开|危险|有关|确定|决定|他们|她们|你们|自己|必须')
PROTECTED=('accepted','important','overlap','presence','keepCritical','keepTerm','weakWord','isolatedSpeech',
           'staleAudio','mismatch','sameDraft','spellingReview','incompleteCheck','hiddenSpeech','silent',
           'protected','verbatim','keepFact','keepSpoken','leadingReview','keepRecord','multipleSpeakers')


@dataclass(frozen=True)
class Option:
    p:int
    word:str
    prior:float
    rank:int
    peers:int
    timing:float
    probability:float
    multi_score:float
    concurrent:float

    @property
    def multi(self):
        return len(self.word)>1


def safe_text(text):
    if not isinstance(text,str) or not 7<=len(text)<=125 or not OPEN.fullmatch(text):return False
    if not 6<=len(clean(text))<=96:return False
    return not any(p.search(text)for p in (RISK,SENSITIVE,LITERAL,NOISE,SCOPE,TITLE,LIMIT,META))


def safe_word(text,x,p,w):
    if not (2<=p<=len(x)-2 and re.fullmatch('[一-鿿]{1,5}',w)):return False
    if w in x[max(p-4,0):p+4]or x.count(x[p-2:p+2])!=1:return False
    value=insert(text,p,w)
    if not safe_text(value)or CRITICAL.findall(value)!=CRITICAL.findall(text):return False
    if len(w)==1:
        if not FUNCTION.fullmatch(w):return False
    elif not LINK.fullmatch(w) and (DANGER.search(w) or SUBJECT.search(w) or CRITICAL.search(w)):return False
    site=list(HAN.finditer(text))
    cut=text[site[p-1].end():site[p].start()]
    if re.search('[。！？!?；;：:、]',cut)or cut and len(w)==1:return False
    if SCOPE_NEAR.search(x[p-2:p+2]):return False
    if len(w)==1 and (CRITICAL.search(x[p-2:p+2]) or re.search('强|会|该|能|禁|应|直接|同意|单独|已经|还是|取代',x[max(0,p-3):p+3])):return False
    if x[p-2:p]==x[p:p+2] or (len(w)>1 and w[0]==w[-1]):return False
    if x[p-1]==w[0] or w[-1]==x[p]:return False
    if re.search(r'(.{1,4})\1',x[p-2:p]+w+x[p:p+2]):return False
    return True


def packet_allowed(value,text,audit):
    if value!=text or not safe_text(text)or any(audit.get(k)for k in PROTECTED):return False
    return not audit.get('manual')or (any(audit.get(k)for k in ('gapReview','junctionReview','rapidReview'))
                      and audit.get('reviewMs') and not any(audit.get(k)for k in ('listenFor','suggestion','excerpt')))


def scores(heads,scene,ev,track,temporal=None):
    b=predict(heads['timing'],scene.features)
    c=predict(heads['repeatTiming'],scene.features)
    if temporal is not None:temporal.extend((scene,b,c))
    proposals,table=rows(scene,ev,track)
    q=estimate(heads['candidate'],table) if proposals else ()
    out=[]
    for z,v in zip(proposals,q,strict=True):
        p=z.pos
        if p<2 or p+2>len(scene.x):continue
        other=float(scene.slots[p].concurrent)
        if other>.38:continue
        out.append(Option(p,z.word,float(z.score),int(z.rank),int(z.peers),
                  float((b[p,1]+c[p,1])*.5),float(v[0]),float(v[1]),other))
    return out


def worth(c):
    """First view alone determines eligibility for the two supporting views."""
    if c.concurrent>.32 or not -5.3<=c.prior<=.01 or c.rank>4:return False
    if c.multi:
        return bool(c.timing>=.46 or c.multi_score>=.38 or c.probability>=.55)
    return bool(FUNCTION.fullmatch(c.word) and c.probability>=.48 and c.prior>=-3.35)


def priority(c):
    base=max(c.probability,c.multi_score,c.timing if c.multi else 0.)
    return (int(c.multi),base+.07*c.peers+.03*c.prior-.05*c.rank)


def relevant(c):
    if c.concurrent>=.29 or c.prior< -5.3 or c.rank>4:return False
    if c.multi:
        return bool(c.timing>=.45 or c.multi_score>.34 or c.probability>.6)
    return bool(c.peers>=1 and c.prior>=-3.1 and c.probability>.68)


def supported(c,d):
    n=2 if c.multi else 1
    return (d.complete and d.sameRight and d.hasRight and 1<=d.begin<=d.end<=306
            and n<=d.extra<=len(c.word)*3+1 and n<=d.movement<=len(c.word)*3+2
            and d.offset>=1 and abs(d.trail)<=1 and abs(d.onset)<=2 and d.anchor>=-.45
            and d.delta>=-5.5 and d.claim>=-5.6 and c.concurrent<.28)


def overlaps(audit,interval):
    if not audit.get('manual'):return True
    if not audit.get('reviewMs'):return False
    a,b=audit['reviewMs']
    x,y=interval
    return a<=x+(y-x)*.35 and b>=y-(y-x)*.35


def phones(track,d,w):
    left=max(0,int(d.begin)-1)
    right=min(len(track.logp),int(d.end)+2)
    if left>=right or track.simultaneous is None:return
    peaks=[]
    for letter in w:
        ids=track.alphabet.mapping.get(letter,())
        if not ids:return
        values=track.logp[left:right,list(ids)].max(axis=1)
        peaks.append((float(values.max()),int(values.argmax())+left-int(d.begin)))
    other=float(track.simultaneous[left:right,0].max())
    return peaks,other


def corroborate(heard,x,p,z):
    pattern=x[p-2:p]+z+x[p:p+2]
    return sum(clean(t).count(pattern)==1 for t in heard[1:])


def measurements(values):
    # Compare one token-position likelihood across the full set of waves.
    # Masking a flank can change the continuation cost even with an intact
    # word. Measure the word separately and require an undamaged right anchor.
    if values is None or len(values)!=10:return
    raw=np.array([(v[0],v[1],v[3])for v in values],dtype=float)
    if not np.isfinite(raw).all():return
    delta,word,right=raw.T
    main=float(np.median(word[:5]))
    sides=float(min(word[5:7]))
    target=float(np.median(word[7:]))
    return (main,sides,target,float(max(word[7:])),float(np.median(delta[:5])),
            int(sum(word[:5]>-3.4)),float(np.median(right[7:])),int(sum(delta[:5]>0)))


def certified(c,d,stat,counts,speech,full):
    """Separate confidence standards for a lexical insert, linker and one phone."""
    if not stat or not speech or not supported(c,d):return
    n,pair,context,extent=counts.get(c.word,(0,0,0,0))
    rivals=max((v[0]for w,v in counts.items()if w and w!=c.word),default=0)
    keep=counts.get('',[0])[0]
    cost,sides,muted,peak,margin,consistent,anchor,wins=stat
    ev,other=speech
    if (rivals or keep>1 or other>=.23 or c.concurrent>=.24 or c.rank>=4 or c.prior< -3.05 or
            d.delta< -3.3 or d.claim< -3.6 or d.anchor<-.33 or cost< -2.7 or margin< -2.7 or
            consistent<4 or muted>cost-8.5 or muted>sides-3.2 or peak>cost-5.8 or anchor< -2.7 or
            ev[0][0]<-3.55 or any(s< -9. for s,_ in ev) or not all(o>=-1 for _,o in ev)):return
    if any(ev[k][1]>=ev[k+1][1]for k in range(len(ev)-1)):return
    if c.multi:
        if (n>=10 and pair>=7 and context>=9 and extent>=7 and c.timing>=.79 and
                (c.multi_score>.45 or ev[0][0]>-2.5) and wins>=1 and other<.1 and
                (ev[-1][0]>-4.8 or n>=11 and keep==0 and context>=10) and d.movement>=len(c.word)+1):
            return 'word'
        if (LINK.fullmatch(c.word) and full>=1 and c.peers>=1 and n>=4 and pair>=3 and
                context>=4 and extent>=7 and c.timing>.87 and min(c.probability,c.multi_score)>.7
                and all(s> -3.4 for s,_ in ev) and cost> -1.8 and muted<sides-8. and peak< -11.):
            return 'connector'
    elif (n>=9 and pair>=8 and context>=7 and extent>=8 and c.probability>=.86 and
            full==2 and c.peers==2 and other<.12 and c.concurrent<.18 and
            muted<=-16. and sides-muted>=6.5 and peak<=-10. and ev[0][0]>-3.3):
        return 'function'

def ready(c):
    # A competing quantity can lead to a time-only question. It never
    # enters the lexical acceptance path.
    return (c.multi and c.timing>=.46 and c.rank<=3 and c.prior>=-3.1 and
            c.concurrent<.2 and len(c.word)==2 and c.word=='一个')


def single(c):
    return (c.peers>=2 and c.probability>.82 and c.prior>=-2.8 and
            c.concurrent<.18 and FUNCTION.fullmatch(c.word))


def allowed(audit,pcm,track,text,option,change):
    region=focus(change.begin,change.end,len(pcm)//32)
    if not region or not overlaps(audit,region):return
    if (audit.get('junctionIndex')is not None and abs(audit['junctionIndex']-option.p)>0):return
    facts=phones(track,change,option.word)
    if not facts:return
    peaks,other=facts
    if other>=.24 or peaks[0][0]< -6.2:return
    if (not option.multi and not single(option)) or not supported(option,change):return
    if not option.multi and audit.get('manual'):return
    return facts,region


def _window(interval,length):
    a,b=interval
    return [max(0,a-510),min(length//32,b+550)]


def local_votes(net,tower,pcm,change,x,p):
    hypotheses=listen(net,tower,pcm,change.begin,change.end)
    if len(hypotheses)<10:return {}
    return paths(x,p,hypotheses)


def decision(net,tower,text,pcm,track,heard,eligible,audit):
    x=clean(text)
    heard_by_site={}
    ambiguity=None
    verified=[]
    # Bound worst-case latency and avoid competing edits to the same turn.
    if len(eligible)>4 or len({q.p for q,_,_,_ in eligible})>2:return
    for q,d,facts,region in eligible:
        key=q.p,d.begin,d.end
        if key not in heard_by_site:
            heard_by_site[key]=local_votes(net,tower,pcm,d,x,q.p)
        votes=heard_by_site[key]
        n,pair,context,extent=votes.get(q.word,(0,0,0,0))
        rivals=max([v[0]for w,v in votes.items() if w and w!=q.word]or[0])
        keep=votes.get('',[0])[0]
        if (q.multi and n>=3 and rivals>=3 and n+rivals>=9 and keep<=1 and
                q.prior>=-3. and d.claim>=-3. and not audit.get('manual')):
            ambiguity=region
        if rivals or keep>1 or (n<4 if q.multi else n<9):continue
        if not safe_word(text,x,q.p,q.word):continue
        if q.multi and n<10 and not LINK.fullmatch(q.word):continue
        if pair<3 or context<4 or extent<7:continue
        full=corroborate(heard,x,q.p,q.word)
        if n<10 and q.multi and not full or not q.multi and full<2:continue
        values=compare(net,tower,pcm,text,q.p,q.word,d.begin,d.end)
        stat=measurements(values)
        kind=certified(q,d,stat,votes,facts,full)
        if kind:
            verified.append((q,region,n,full,kind,stat))
    if ambiguity is not None:
        return text,dict(audit,review=1,manual=1,detected=1,possibleMulti=1,clockReview=1,
                         competingReadings=1,reviewMs=_window(ambiguity,len(pcm)))
    if len(verified)!=1:return
    q,interval,count,full,kind,stat=verified[0]
    value=insert(text,q.p,q.word)
    if clean(value)!=x[:q.p]+q.word+x[q.p:]:return
    # A review-only trace cannot be silently consumed by an edit at a
    # different site, and must never leave a stale replay warning behind.
    info={k:v for k,v in audit.items()if k not in
          ('manual','junctionReview','gapReview','rapidReview','listenFor','suggestion','excerpt',
           'isolateMs','reviewMs','uncertainCopy','gapScoreShown')}
    info.update(review=1,detected=1,accepted=1,possibleMulti=int(q.multi),added=len(q.word),
                clockRestored=1,clockType=kind,clockLocal=count,clockWhole=full,
                clockLoss=round(float(stat[0]-stat[2]),3),clockControls=round(float(stat[1]-stat[2]),3),
                reviewMs=_window(interval,len(pcm)))
    return value,info


def attempt(tap,heads,track,rec,pcm,text,state,audit,temporal,observed=None):
    from teacher19 import inspect
    from pulse19 import evaluate
    from audio18 import review
    net,tower=tap.scorer,tap.extract
    tokenizer=net.tokenizer
    codes=tokenizer.encode(text)
    if len(codes)>158 or ''.join(map(tokenizer.piece,codes))!=text:return
    from once19 import read
    frames=read(tower,pcm)
    if not 3<=len(frames)<=308 or len(track.logp)!=len(frames):return
    ev=inspect(net,[frames],[text])[0]
    if observed is not None:observed.append(ev)
    x=clean(text)
    def prepare(others):
        scene=collect(track,text,others,ev,tokenizer,len(pcm)//32)
        if scene is None or scene.x!=x:return []
        return scores(heads,scene,ev,track,None if others else temporal)
    initial=prepare(())
    if audit.get('keepSpoken'):return
    if not any(worth(q) and (safe_word(text,x,q.p,q.word)or ready(q))for q in initial):return
    packet=state.get('packet')
    if packet is None:
        packet=review(rec,pcm,initial=text)
        state["packet"]=packet
    heard=packet['heard']
    if (len(heard)!=3 or heard[0]!=text or not all(isinstance(v,str) and v and len(v)<=165 for v in heard)):return
    options=[c for c in prepare(heard[1:]) if relevant(c)and (c.multi or single(c))
             and (safe_word(text,x,c.p,c.word)or ready(c))]
    if not 1<=len(options)<=9:return
    options.sort(key=priority,reverse=True)
    shifts=evaluate(net,frames,text,ev,[(v.p,v.word)for v in options])
    evidence=[]
    for q,d in zip(options,shifts,strict=True):
        if not supported(q,d):continue
        facts=allowed(audit,pcm,track,text,q,d)
        if facts:evidence.append((q,d,*facts))
    if not evidence:return
    return decision(net,tower,text,pcm,track,heard,evidence,audit)


def replay(tap,heads,track,rec,pcm,text,state,audit,editor=None):
    temporal=[]
    observed=[]
    accepted=attempt(tap,heads,track,rec,pcm,text,state,audit,temporal,observed)
    if accepted or len(temporal)!=3 or audit.get('manual') or audit.get('reviewMs'):
        return accepted
    import grain19
    area=grain19.review(*temporal,track,len(pcm)//32)
    if area:
        return text,dict(audit,review=1,detected=1,possibleMulti=1,manual=1,
                         clockReview=1,intervalSpeech=1,reviewMs=area)
    if getattr(editor,'coverage',None):
        import coverlisten19
        location=coverlisten19.check(editor,tap,*temporal,track,pcm)
        if location:
            interval,kind=location
            return text,dict(audit,review=1,detected=1,possibleMulti=1,manual=1,
                             clockReview=1,coverageReview=1,coverageKind=kind,reviewMs=interval)
    if observed and getattr(editor,'early',None):
        from syllable19 import restore
        result=restore(editor,tap,track,rec,pcm,text,state,audit,observed[0])
        if result:return result
        import anchorcheck19
        area=anchorcheck19.check(tap,heads,track,text,state,audit,observed[0])
        if area:
            return text,dict(audit,review=1,detected=1,possibleMulti=1,manual=1,
                             clockReview=1,uncertainJoin=1,reviewMs=area)
    import polarity19
    match=polarity19.window(tap,rec,pcm,text,state,*temporal,track)
    if match:
        area,votes,question=match
        return text,dict(audit,review=1,detected=1,possibleMulti=int(question),manual=1,
                         important=1,polarityReview=1,polarityLocal=votes,reviewMs=area)


def recheck(editor,rec,pcm,text,state,result):
    heads=getattr(editor,'clocks',None)
    if not heads or not all(k in heads for k in ('timing','repeatTiming','candidate')):return result
    value,info=result
    if not 32*1100<=len(pcm)<=32*21800:return result
    checked={k:v for k,v in info.items()if k!='keepSpoken'}
    if not packet_allowed(value,text,checked)or (info.get('manual')and info.get('keepSpoken')):return result
    track=state.get('track')
    if (track is None or getattr(track,'simultaneous',None)is None or not hasattr(rec,'models')
            or not hasattr(editor,'_listen')):return result
    return editor._listen(rec.models,lambda tap:replay(tap,heads,track,rec,pcm,text,state,info,editor)) or result


