"""Second-pass agreement for collapsed words.

Only evaluate candidates actually produced by two independent time shifts of
the current waveform. No correction list. Reject contradictory spellings and
underspecified repairs even if their acoustic probability is high.
"""
from difflib import SequenceMatcher
import re
import numpy as np

from audio18 import clean,HAN,CRITICAL,NOISE,NAME_BEFORE,NAME_AFTER
from alignment19 import LATIN
from bridge19 import risk
from lexical19 import frequency
from listen19 import moment
from support19 import SENSITIVE,UNCERTAIN,REPEATED
from switchback19 import literal

EXCLUDE=re.compile('否|不|没|非|别|勿|未|无|他|她|它|我|你|们|谁|咱|您|给|能|要|想|还|该|应|可|允许|得|'
                   '去|来|买|卖|借|贷|同意|开|关|再|才|只|多少|很|太|已经|必须|至少|上限|下限|前|后|'
                   '这|那|的|地|嗯|呃|啊|哦|呀|哈|呢|吗|吧|啊|哎|嘛|[零〇一二三四五六七八九十百千万亿两0-9]')
LIMIT=re.compile(r'[“”"「」『』《》#@/\\\n]|药|毒|银行|收款|付款|改口|口误|原文|纠正|名字|人名|姓名|字面|代号|时刻|票号|同音')
ZH=re.compile('[一-鿿]')


def confused(track,text):
    """A short extra run between two reliable matches merits a full reread."""
    if len(text)>98 or LIMIT.search(text) or SENSITIVE.search(text):
        return False
    units,_,pairs=track.hypotheses(text)
    if not 7<=len(units)<=90 or len(pairs)<.68*len(units):
        return False
    for (i,p),(j,q) in zip(pairs,pairs[1:]):
        if not (1<=i and j+1<len(units) and 1<=j-i<=2 and j-i<q-p<=4):
            continue
        if min(z.probability for z in track.events[p:q+1])<.55:
            continue
        if any(z.number or z.phone in (LATIN,-1) for z in units[i:j+1]):
            continue
        if re.search(r'[\W_]',text[units[i].end:units[j].start]):
            continue
        return True
    return False


def deltas(x,s):
    if not s or len(s)>180 or NOISE.search(s) or literal(s):
        return
    other=clean(s)
    if other==x:
        return
    for kind,i,j,a,b in SequenceMatcher(None,x,other,autojunk=False).get_opcodes():
        if kind not in ('insert','replace') or not 1<=b-a<=4 or b-a<j-i:
            continue
        if min(i,a,len(x)-j,len(other)-b)<1:
            continue
        left=right=0
        while left<min(i,a,9) and x[i-1-left]==other[a-1-left]:
            left+=1
        while right<min(len(x)-j,len(other)-b,9) and x[j+right]==other[b+right]:
            right+=1
        word=other[a:b]
        if left+right<7 or min(left,right)<1 or EXCLUDE.search(x[i:j]+word) or not HAN.fullmatch(x[i:j]+word):
            continue
        if min(left,right)<2 and not (max(left,right)>=7 and x[:i].count(x[:i][-1:])==1 and i==1):
            continue
        yield i,j,word


def preference(editor,x,y,i,j,k):
    model=editor.semantic.load()
    original,changed=model.encode(x),model.encode(y)
    if min(changed[i+1:k+1]+original[i+1:j+1])<5:
        return
    test=[]
    for source,end in ((original,j),(changed,k)):
        for at in [i,end+1,*range(i+1,end+1)]:
            row=source.copy()
            row[at]=4
            test.append((row,at,source[at]))
    scores=[]
    for lo in range(0,len(test),8):
        grp=test[lo:lo+8]
        batch=model.predict([p for p,_,_ in grp])
        scores.extend(res[at-1] for res,(_,at,_) in zip(batch,grp))
    logp=np.array([float(row[goal])-np.logaddexp.reduce(row.astype(np.float64))
                   for row,(_,_,goal) in zip(scores,test)])
    split=j-i+2
    gain=float(logp[split:].sum()-logp[:split].sum())
    masked=min((float(scores[2+q][changed[i+1+q]]-scores[2+q][original[i+1+q]])
                for q in range(j-i)),default=0.)
    return float(model.evidence(x,y)),gain,masked,float(logp[split+2:].min())


def witness(t,x,y,i,k):
    before=t.likelihood(x)
    after=t.likelihood(y)
    if before is None or after is None:
        return -100.,0.,None
    mapping=dict(t.hypotheses(y)[2])
    events=t.events
    delta=after-before
    if any(a not in mapping for a in range(i,k)) or mapping[k-1]-mapping[i]!=k-i-1:
        return delta,0.,None
    run=events[mapping[i]:mapping[k-1]+1]
    return delta,min(z.probability for z in run),(moment(run[0])//16,moment(run[-1])//16)


def candidates(editor,track,text,heard):
    if (not 7<=len(text)<=110 or len(heard)!=2 or LIMIT.search(text) or SENSITIVE.search(text)
            or literal(text) or NOISE.search(text)):
        return
    x=clean(text)
    if len(x)>90:
        return
    positions=[m.start() for m in ZH.finditer(text)]
    if len(x)!=len(positions):
        return
    for i,j,word in sorted(set(deltas(x,heard[0]))&set(deltas(x,heard[1]))):
        y=x[:i]+word+x[j:]
        k=i+len(word)
        if (y==x or CRITICAL.findall(x)!=CRITICAL.findall(y) or UNCERTAIN.search(word) or
                risk(x,y,i,j,word) or NAME_BEFORE.search(x[max(0,i-4):i]) or NAME_AFTER.match(x[j:j+5])):
            continue
        # Do not move punctuation, displace a repeated fragment or turn one
        # attested name into another. The original word may be a valid alias.
        if (positions[j]-positions[i-1]!=j-i+1 or
                any(y[p:p+n]==y[p+n:p+2*n] for n in range(1,5)
                    for p in range(max(0,i-2*n+1),min(k,len(y)-2*n+1))) or
                x[i:j] and x.count(x[i:j])>1 and j-i>1 or REPEATED.search(y)):
            continue
        a=frequency(editor,x,i) if j>i else 0
        b=frequency(editor,y,i)
        if min(a,b)>=5 or len(word)>1 and word in x:
            continue
        same=track.alphabet.phones(x)==track.alphabet.phones(y)
        if same and (j-i!=len(word) or any(editor.index.distance(u,v)!=0 for u,v in zip(x[i:j],word))):
            continue
        if not same and (len(word)>2 and x[i:j] or b<5):
            continue
        proof=preference(editor,x,y,i,j,k)
        if not proof:
            continue
        prior,gain,margin,low=proof
        if same:
            if (margin<5.5 or gain<5.5 or prior<.87 or a>0 or b<5 or low<-4
                    or not editor.heard_spelling(x,y)):
                continue
        elif k==j:
            if prior<.94 or gain<6. or margin<3. or low<-3.:
                continue
        elif prior<.86 or gain<3. or low<-3.5:
            continue
        out=text[:positions[i]]+word+text[positions[j]:]
        yield (i,j,k,x,y,out,same)


def verify(editor,rec,pcm,track,text,heard,views):
    options=list(candidates(editor,track,text,heard))
    if len(options)!=1:
        return
    i,j,k,x,y,out,same=options[0]
    if same:
        return out,dict(spellingVerified=1,spellingReview=1,dualSpelling=1)
    initial,_,interval=witness(track,x,y,i,k)
    if initial<1. or interval is None:
        return
    if len(views)!=6:
        from phase19 import audio_views,PHASES
        clips=list(audio_views(pcm))
        if len(clips)!=len(PHASES):
            return
        views=[track,*editor.shifted(rec.models,clips)]
    proof=[witness(t,x,y,i,k) for t in views]
    support=sum(val>=.5 for _,val,_ in proof)
    wins=sum(delta>1. for delta,_,_ in proof)
    median=float(np.median([delta for delta,_,_ in proof]))
    if wins<5 or median<2 or support<4:
        return
    a,b=interval
    return out,dict(verifiedWord=1,acousticVotes=support,agreement=2,
                    reviewMs=[max(0,a-220),min(len(pcm)//32,b+240)],
                    accepted=int(k>j),added=k-j)

