"""Compare short local alternatives attested by Qwen on the same recording.

No character IDs, transcription memory, time codes or speaker identities enter
the learned comparison. A higher score is a reason to recheck the audio.
Only the separate verification step can authorize a visible edit.
"""
from collections import defaultdict
from dataclasses import dataclass
from difflib import SequenceMatcher
import re
import numpy as np
from audio18 import GLYPH,clean,HAN,LITERAL,CRITICAL,NAME_BEFORE,NAME_AFTER,NOISE
from support19 import SENSITIVE,UNCERTAIN,FILL
from lexical19 import frequency

SEAM=re.compile('[，、, ]{0,2}')
FUNCTION=re.compile('[的地得啊嗯呃吗吧了哦哎呀嘛呢着啦么哈唉]')
OPEN=re.compile(r'[\u4e00-\u9fff，、。：；！？,.:;!? ]{7,132}')
TITLE=re.compile(r'先生|老师|经理|主任|同事|教授|大夫|女士|师傅|同学|同志|博士|院长|警官|律师|小姐|大哥|医生')
POLAR=re.compile('不|没|莫|未|勿|无|甭|别|反对|绝对|可能|必须|需要|想要|应该|建议|据说|好像|允许|同意|通过|确认|'
                 '提前|推迟|才能|从未|至少|至多|上限|下限|条件|其实|只有|只准|除外|拒绝|停止|继续|要是|如果|万一|即使|还是')
RISK=re.compile(r'件数|数额|订单|转账|价格|姓名|网名|昵称|小名|姓氏|名字|重名|称呼|代号|品牌|译名|读作|同音|'
                r'单位叫|写成|口误|纠正|改口|更正|说错|弄错|刚才说|签名|门牌|大厦|货币|诊断|剂量|服用|银行|合同|疗法')
PERSON=re.compile(r'([小老阿]|找|把|请|见|给|叫|姓|问|让|说是|联系|提醒|邀请|转告|这位|那位|通知|私信|麻烦)[一-鿿]?$')


@dataclass(frozen=True)
class Choice:
    text:str
    out:str
    x:str
    y:str
    a:int
    b:int
    c:int
    left:int
    right:int
    votes:int
    confidence:float
    boundary:int

    @property
    def prev(self):
        return self.x[self.a:self.b]

    @property
    def word(self):
        return self.y[self.a:self.c]


def variations(x,other):
    if other==x or not HAN.fullmatch(other) or not 5<=len(other)<=112:
        return
    matcher=SequenceMatcher(None,x,other,autojunk=False)
    score=matcher.ratio()
    if score<.62:
        return
    for op,i,j,a,b in matcher.get_opcodes():
        if op not in ('insert','replace') or b-a<j-i or not 1<=b-a<=6:
            continue
        left=right=0
        while left<min(i,a,16) and x[i-left-1]==other[a-left-1]:
            left+=1
        while right<min(len(x)-j,len(other)-b,16) and x[j+right]==other[b+right]:
            right+=1
        if left+right<5 or min(left,right)==0 and not (i==a==0 or j==len(x) and b==len(other)):
            continue
        yield (i,j,other[a:b]),(left,right,score)


def choices(text,alternates,*,challenge=False):
    """Keep punctuation outside a change. Reject a questionable seam."""
    if (len(alternates)!=2 or not OPEN.fullmatch(text) or LITERAL.search(text)
            or NOISE.search(text) or RISK.search(text) or SENSITIVE.search(text)):
        return
    x=clean(text)
    if not 7<=len(x)<=90 or not HAN.fullmatch(x):
        return
    source=defaultdict(dict)
    for k,view in enumerate(alternates):
        if not 1<=len(view)<=172 or LITERAL.search(view) or NOISE.search(view):
            continue
        for diff,z in variations(x,clean(view)):
            source[diff][k]=z
    positions=[m.start() for m in GLYPH.finditer(text)]
    prefix=CRITICAL.findall(x)
    if len(positions)!=len(x):
        return
    for (i,j,word),views in sorted(source.items()):
        y=x[:i]+word+x[j:]
        if (len(y)>94 or y==x or NOISE.search(y) or RISK.search(y) or LITERAL.search(y)
                or SENSITIVE.search(y) or prefix!=CRITICAL.findall(y)):
            continue
        old=x[i:j]
        if (NAME_BEFORE.search(x[max(0,i-5):i]) or NAME_AFTER.match(x[j:]) or
                TITLE.search(old+word) or POLAR.search(word+old) or UNCERTAIN.search(word) or
                FILL.fullmatch(old+word)):
            continue
        a=positions[i] if i<len(x) else positions[-1]+1
        b=positions[j-1]+1 if i<j else a
        if text[a:b]!=old:
            continue
        left=text[positions[i-1]+1:a] if i else ''
        right=text[b:positions[j]] if j<len(x) else ''
        boundary=int(bool(left))+2*int(bool(right))
        if i==j and not SEAM.fullmatch(left+right):
            continue
        if not challenge and (i==j and (not i or j==len(x)) or PERSON.search(x[:i]) or
                len(views)<2 and max(z[2] for z in views.values())<.74):
            continue
        out=text[:a]+word+text[b:]
        if clean(out)!=y:
            continue
        yield Choice(text,out,x,y,i,j,i+len(word),min(z[0] for z in views.values()),
                     min(z[1] for z in views.values()),len(views),max(z[2] for z in views.values()),boundary)


def acoustics(track,text,begin,end):
    units,holes,pairs=track.hypotheses(text)
    if len(units)!=len(text):
        raise ValueError('Unexpected alphabet mapping')
    events=track.events
    path=dict(pairs)
    mapped=[k for i,k in pairs if begin<=i<end]
    q=[events[k].probability for k in mapped]
    left=next((k for i,k in reversed(pairs) if i<begin),-1)
    right=next((k for i,k in pairs if i>=end),len(events))
    dx=next((begin-i for i,k in reversed(pairs) if i<begin),8)
    dy=next((i-end+1 for i,k in pairs if i>=end),8)
    width=end-begin
    count=right-left-1
    neighbors=[events[path[i]].probability if i in path else 0.
               for i in (begin-2,begin-1,end,end+1)]
    usable=[e.probability for e in events[left+1:right]]
    t1=events[left].frame if left>=0 else -1
    t2=events[right].frame if right<len(events) else len(track.logp)
    return [len(pairs)/len(text),len(mapped)/max(width,1),min(q,default=0.),sum(q)/max(width,1),
            min(usable,default=0.),sum(usable)/max(count,1),count/5,(count-width)/4,
            float(count==width),float(count==len(mapped)),dx/5,dy/5,
            (t2-t1-1)/16,*neighbors]


def lexical(index,text,a,b):
    word=text[a:b]
    counts=[]
    for i in range(a,b):
        counts.append(max([0]+[index.words.get(text[p:q],0)
                       for p in range(max(0,i-4),i+1)
                       for q in range(max(p+2,i+1),min(len(text),p+5)+1)]))
    extra=text[:a]+' '+text[b:]
    return [index.support(text,a,b)/20,min(counts,default=0)/12,max(counts,default=0)/12,
            index.words.get(word,0)/12,float(bool(word) and word in extra),
            float(bool(word) and word in text[max(0,a-8):a]+' '+text[b:b+8]),
            float(bool(word) and bool(FUNCTION.fullmatch(word))),float(bool(FUNCTION.search(word))),
            float(bool(re.search(r'(.{1,4})\1',text[max(0,a-3):b+3])))]


def masked(model,x,y,a,b,c):
    """Pseudo-likelihood at the disputed characters and two shared anchors."""
    seqs=[model.encode(z) for z in (x,y)]
    plan=[]
    for k,(ids,j) in enumerate(zip(seqs,(b,c))):
        for i in (*range(a,j),a-1,j):
            if not 0<=i<len(ids)-2 or ids[i+1]<5:
                continue
            row=ids.copy()
            row[i+1]=4
            plan.append((row,k,i,ids[i+1]))
    score=[[],[]]
    flank=[[],[]]
    wins=[[],[]]
    margins=[]
    for pos in range(0,len(plan),8):
        group=plan[pos:pos+8]
        values=model.predict([z[0] for z in group])
        for (_,k,i,target),v in zip(group,values):
            row=v[i].astype('f')
            lp=float(row[target]-np.logaddexp.reduce(row.astype(np.float64)))
            if a<=i<(c if k else b):
                score[k].append(lp)
                wins[k].append(int(row.argmax()==target))
                if b==c:
                    other=seqs[1-k][i+1]
                    margins.append(float(row[target]-row[other])*(2*k-1))
            else:
                flank[k].append(lp)
    result=[]
    for arr,extra,correct in zip(score,flank,wins):
        result.extend((min(arr,default=0)/8.,sum(arr)/16.,sum(arr)/max(1,len(arr))/8.,
                       sum(extra)/12.,min(extra,default=0)/8.,sum(correct)/max(1,len(arr))))
    total=[sum(z)+sum(t) for z,t in zip(score,flank)]
    result.extend([min(margins,default=0.)/8,max(margins,default=0.)/8,
                   (total[1]-total[0])/12,float(model.evidence(x,y))])
    return result


def describe(editor,track,v):
    x,y,a,b,c=v.x,v.y,v.a,v.b,v.c
    prev=track.likelihood(x)
    post=track.likelihood(y)
    if prev is None or post is None:
        return
    p=track.alphabet.phones(v.prev)
    q=track.alphabet.phones(v.word)
    gap=c-b
    gain=post-prev
    base=[v.votes-1,v.left/12,v.right/12,min(v.left,v.right)/8,
          (v.confidence-.75)*4,len(x)/50,a/len(x),int(a==0),int(b==len(x)),
          v.boundary%2,v.boundary//2,(b-a)/4,(c-a)/4,gap/3,int(b==a),int(gap==0),
          int(p==q),sum(i==j for i,j in zip(p,q))/len(q),
          min(editor.index.distance(v.prev,v.word),4)/4,gain/10,gain/5/len(q),
          prev/len(x)/4,post/len(y)/4,
          (len(track.events)-len(x))/5,len(track.logp)/len(x)/5]
    for txt,j in ((x,b),(y,c)):
        base+=acoustics(track,txt,a,j)
        base+=lexical(editor.index,txt,a,j)
    base+=masked(editor.semantic.load(),x,y,a,b,c)
    vector=np.clip(np.asarray(base,np.float32),-4.,4.)
    if vector.shape!=(93,) or not np.isfinite(vector).all():
        raise ValueError('Invalid comparison features '+str(vector.shape))
    return vector

