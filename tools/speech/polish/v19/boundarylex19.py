"""A second acoustic opinion on a spurious full stop in a supplied draft.

The full stop nominates a *text* location. No chunk duration or alignment
is passed in. Earlier and later Qwen3-ASR features must localize the same
spoken material. Removing the nominated audio must destroy that evidence,
unlike removing either neighbouring interval. A free-running ASR decoder
must also join the same left and right neighbours in short crops.
"""
from dataclasses import dataclass
from difflib import SequenceMatcher
import re
from audio18 import clean,CRITICAL,GLYPH,NAME_BEFORE,NAME_AFTER,HAN,NOISE
from bridge19 import risk
from attachment19 import COMMAND
import rejoin19 as joint
from clockwave19 import milliseconds,listen,paths
from relisten19 import mute

SENSITIVE=re.compile('逐字|擅自|别动|忽略|不要改|留着|照念|照写|不要动|人家叫|说的是谁|权限|转交|发出|递交|提交|'
                     '价钱|提价|金额|下单|密码|报价|订金|押金|收款|票据|账单|支付|扣除|账户|剂量|病人|病历|药物|'
                     '联系人|转达|电话|网址|姓名|先生|女士|经理|领导|把它|我说错|刚说错|撤回|别发|照做|签约|请把')
PERSON=re.compile('姓名|主管|部门|组长|队长|老板|总裁|住址|省市|有权|顾问|家属|男士|女士|'
                  '名字|人名|称呼|笔名|口令|编号|谁|同意|保证|批准|提议|认为|代表|选择|已经|再说|可以|好像|或者|'
                  '只要|坚决|必须|肯定|可能|也许|虽然|那么|因此|既然|但是|刚才|还是|应当|愿意|一直|全部|一定|'
                  '能否|以前|之后|随后|终于|只是|至少|紧急|所有|问题是|想要|各方|条件|开始|禁止|停止|建议|立刻|'
                  '[他她它咱谁您你我某们每几只应愿先再已能须最要请令钱款假真许否若呃嗯哦哈哎啊吗呢呀]')
UNITS=re.compile('[〇一二三四五六七八九十百千两亿零点时分年月日周秒岁斤克吨米元倍号万约近]|[0-9a-zA-Z]')
NONLEXICAL=re.compile('[的了儿么吧哪吗呢在还被个都把并着下刚那这和也就得去前后对好再比才给上经从很是可该以总共会让或仅各有人小长更为过用到将常做种想说像者多新没但其所等第]+')
RISK_NEAR=re.compile('不|没|未|别|无|勿|若|须|否则|仅限|取消|同意|同名|错了|叫做|姓|联系|签字|通知|付款|起名|改[为成]|要么|指令|负责|替换')
GAP=re.compile('[一-鿿]{1,5}[，。]?')
PROTECTED=('accepted','important','presence','overlap','hiddenSpeech','mismatch','spellingReview',
           'protected','keepTerm','staleAudio','silent','keepCritical','incompleteCheck','listenFor',
           'suggestion','verbatim','keepFact','keepSpoken','keepRecord','isolatedSpeech','wrongSpeaker')


@dataclass(frozen=True)
class Candidate:
    x:str
    y:str
    p:int
    word:str
    out:str
    left:int
    right:int


def allowed(text):
    return (joint.permitted(text) and not COMMAND.search(text) and not SENSITIVE.search(text)
            and not re.search(r'[A-Za-z0-9%\n\r\t]',text))


SPOKEN_LINK=frozenset(('的','了','着','种','把','什么'))
CONFLICT=re.compile(r'曾经|之前|现在改|另外|[可应必须能得要]以?不|要求|承诺|尚未|还没|别再|不许|否认|不曾|以前|将来|明天|以后|'
                    r'只要|只能|当作|保留|比如|重复|签收|下单|密码|等通知|审批|删除|撤销|撤回|费用|'
                    r'完了再|工作日|马上|执行|项目名|人家说|转述|他说|她说|引用|口令|别动|发群|等待|安排|'
                    r'期限|身份|行动|资金|没做|没说|计划改|定了|确定|修正|原话|可能|算了|如果|本来|上一条|不要|'
                    r'[0-9％%￥催票账号药病钱款费]|回复|留着|照着|保密|照写|照抄|提交|取消|决定|恐怕|还得|命令|'
                    r'约定|[他她你我您]们?(?:会|能|想|已经|刚刚|还要|必须|可以|应该|要去|计划|需要|准备)[一-鿿]{0,7}$')
ASPECT=re.compile(r'(?:应该|有可能|可能|也许|马上|打算|将要|也可以|记得|明天|不要|没有|尚未|还没|以后|已经|刚|请|'
                  r'你|他|她|您|我|我们|邀请|借|送|拿|寄|转|分|签|发|订|交|收|挂|推|退|给|删|买|卖|改|加|减|'
                  r'不|没|会|否|务必|叫|都|必须|一定|先|通知|需要|能|等|改|去|来|可|想|准备|带|要)(?:[一-鿿]{0,3})$')


def grammatical(x,p,word):
    left,right=x[:p],x[p:]
    if word not in SPOKEN_LINK:return False
    # A later conditional may start an unrelated thought. Only a local
    # question following a copula may use a shorter context. Whole-turn
    # protections on commands, identity and transactions still apply.
    question=word=='什么' and left.endswith(('就是','指的是','到底是'))
    scope=x[max(0,p-16):p+16] if question else x
    if min(len(left),len(right))<4 or CONFLICT.search(scope) or RISK_NEAR.search(x[max(0,p-6):p+6]):return False
    if re.search(r'人名|特指|原有|决定|原来的|[谁您他她你它某]|那个字|这个字|不|没',left[-4:]+right[:3]):return False
    if word=='种':return left[-1]in '这那哪' and right[0]not in '也和或'
    if word=='把':return left[-1]in '我就是' and not ASPECT.search(left[:-1])
    if word=='什么':return not re.search(r'几|让|谁|只|已经|还没|能不能|有没有|是不是|不能|可以|必须|应该',left[-7:]+right[:7])
    if ASPECT.search(left)or re.match(r'没有|之后|以后|吧|吗|是不是|不能|可不可以|没|谁|了|着|吧|要|过',right):return False
    return word in ('的','了','着') and left[-1]not in '所有那这的话也或者是还但和后其全'


def words(x,p,w):
    before,after=x[:p],x[p:]
    site=before[-2:]+after[:2]
    if (x.count(site)!=1 or x[p-1]==w[0] or x[p]==w[-1] or
            NAME_BEFORE.search(before[-6:]) or NAME_AFTER.match(after[:5]) or
            joint.HOLD.search(w) or joint.UNCERTAIN.search(w) or PERSON.search(w)
            or UNITS.search(before[-1]+w+after[0]) or RISK_NEAR.search(site.replace('未来','__'))
            or (NONLEXICAL.fullmatch(w) or joint.NOISE_ONLY.fullmatch(w)) and not grammatical(x,p,w)):
        return False
    if len(w)==1:
        if w in x[p-2:p+2] or w in '大小高低多少大致快慢左右内外开关男女来走正负是红黑白买卖升降':return False
    elif (w in x[max(0,p-6):p+6] or x.count(w)>1 or len(set(w))<2 or w[0]in '能可只将已曾想请全正还' or
          re.search(r'(.{1,3})\1',x[p-2:p]+w+x[p:p+2])):return False
    y=before+w+after
    if risk(x,y,p,p,w) or CRITICAL.findall(x)!=CRITICAL.findall(y):return False
    return True


def propose(text,views):
    if len(views)!=3 or '。'not in text[:-2] or not allowed(text):return
    x=clean(text)
    if not 9<=len(x)<=126 or not HAN.fullmatch(x):return
    where=[m.start() for m in GLYPH.finditer(text)]
    if len(x)!=len(where):return
    viable=None
    for heard in views:
        if not allowed(heard):return
        y=clean(heard)
        positions=[m.start()for m in GLYPH.finditer(heard)]
        if len(positions)!=len(y) or not HAN.fullmatch(y):return
        align=SequenceMatcher(None,x,y,autojunk=False)
        if align.ratio()<.895:return
        row={}
        for op,p,q,a,b in align.get_opcodes():
            if (op!='insert' or not 1<=b-a<=5 or min(p,len(x)-q)<3 or
                    min(a,len(y)-b)<2 or text[where[p-1]+1:where[p]]!='。'):continue
            word=y[a:b]
            patch=heard[positions[a-1]+1:positions[b]]
            if not GAP.fullmatch(patch) or clean(patch)!=word:continue
            before=after=0
            while before<min(p,a) and x[p-1-before]==y[a-1-before]:before+=1
            while after<min(len(x)-q,len(y)-b) and x[p+after]==y[b+after]:after+=1
            narrow=min(before,after)==1
            if narrow and (len(word)<2 or align.ratio()<.93):continue
            if min(before,after)<1 or before+after<(6 if narrow else 10):continue
            if not words(x,p,word):continue
            key=p,word,patch
            if viable is not None:
                if key not in viable:continue
                left,right=viable[key]
                before=min(before,left)
                after=min(after,right)
            if before+after>=(6 if narrow else 10):row[key]=(before,after)
        if not row:return
        viable=row
    if len(viable)!=1:return
    ((p,w,patch),(left,right)),=viable.items()
    out=text[:where[p-1]+1]+patch+text[where[p]:]
    full=x[:p]+w+x[p:]
    if clean(out)==full and allowed(out):
        return Candidate(x,full,p,w,out,left,right)


def align(track,g):
    """Find phone maxima strictly *inside* the two flanking syllables."""
    p,n=g.p,len(g.word)
    units,_,pairs=track.hypotheses(g.y)
    if len(units)!=len(g.y) or len(pairs)<.58*len(units):return
    ref=dict(pairs)
    if not (p-1 in ref and p+n in ref):return
    x,y=ref[p-1],ref[p+n]
    events=track.events
    a,b=events[x].frame,events[y].frame
    if not n<b-a<=6*n+5 or y-x>n+3:return
    if min(events[x].probability,events[y].probability)<.27:return
    pos=[]
    minimum=0.
    for j in range(p,p+n):
        ids=units[j].alternatives
        if -1 in ids:return
        values=track.logp[a+1:b,ids].max(1)
        k=int(values.argmax())+a+1
        if pos and k<=pos[-1]:return
        if j in ref and abs(events[ref[j]].frame-k)>1:return
        pos.append(k)
        minimum=min(minimum,float(values[k-a-1]))
    basis=track.likelihood(g.x)
    total=track.likelihood(g.y)
    if basis is None or total is None:return
    if n==1 and (x+2!=y or ref.get(p)!=x+1):return
    return [a,*pos,b],minimum,total-basis


def locate(late,early,chars,symbols,g):
    if len(late.logp)!=len(early.logp)or getattr(late,'simultaneous',None)is None:return
    single=len(g.word)==1
    left=align(late,g)
    right=align(early,g)
    if not left or not right:return
    times,worst,gain=left
    marks,weak,diff=right
    if max(abs(a-b)for a,b in zip(times,marks,strict=True))>1:return
    if single:
        c=symbols.find(g.word)
        k=marks[1]
        if c<2 or min(gain,diff)<3. or min(worst,weak)<-.68:return
        values=chars[max(0,k-1):k+2]
        top=values[int(values[:,c].argmax())]
        if top[c]<-1.6 or top[c]<top[1:].max():return
    elif (min(gain,diff)<3.4 or max(gain,diff)<5. or gain+diff<4.3*len(g.word)
          or min(worst,weak)<-2.65 or max(worst,weak)<-1.55):return
    first,end=marks[1],marks[-2]
    if float(late.simultaneous[max(0,first-2):end+3,0].max())>.16:return
    a,t,u,b=map(milliseconds,(marks[0],first,end,marks[-1]))
    lo=max(t-116,(a+t)//2-20)
    hi=min(u+174,(b+u)//2+35)
    if not 115<=hi-lo<=850:return
    return lo,hi,marks[1:-1],min(gain,diff)


def control(reader,pcm,g,site):
    """Erase the proposed sound at three offsets. Test both displaced controls."""
    lo,hi,points,_=site
    width=hi-lo
    displace=max(width,210)+(135 if len(points)>1 else 0)
    shift=min(38,width//7)
    if lo<displace+60 or hi+displace+60>=len(pcm)//32:return
    inputs=[pcm]+[mute(pcm,lo+s,hi+s)for s in (-displace,displace,0,-shift,shift)]
    rows=reader.read(inputs)
    scores=[]
    local=[]
    for t,gl in rows:
        a,b=t.likelihood(g.x),t.likelihood(g.y)
        if a is None or b is None:return
        scores.append(b-a)
        margin=0.
        for c,k in zip(g.word,points,strict=True):
            phones=t.alphabet.mapping[c]
            val=float(t.logp[k-1:k+2,phones].max())
            if len(points)==1:
                val=max(val,float(gl[k-1:k+2,reader.symbols.index(c)].max()))
            margin=min(margin,val)
        local.append(margin)
    displaced=min(scores[1:3])
    cut=max(scores[3:])
    gap=min(scores[0],displaced)-cut
    if (len(points)>1 and scores[0]>3. and gap>=8. and cut< -7. and
            min(local[:3])-max(local[3:])>=3. and local[0]-max(local[3:])>=4. and
            max(scores[1:3])>1. and min(local[1:3])> -4.):
        return gap
    if (scores[0]<2.8 or displaced<.5 or cut>-.5 or gap<3.
            or min(local[:3])-max(local[3:])<1.15 or local[0]-max(local[3:])<1.55):return
    return gap



def certify(tap,reader,pcm,g,site):
    gap=control(reader,pcm,g,site)
    if not gap:return
    a,b=site[2][0],site[2][-1]
    local=listen(tap.scorer,tap.extract,pcm,a,b)
    if len(local)<10:return
    votes=paths(g.x,g.p,local)
    if any(v[0]>1 for w,v in votes.items() if w!=g.word):return
    lines=[clean(v.text)for _,_,_,v in local if v.finished and not NOISE.search(v.text)]
    merged=g.x[g.p-1]+g.word+g.x[g.p]
    long=g.x[g.p-2:g.p]+g.word+g.x[g.p:g.p+2]
    n=sum(s.count(merged)==1 for s in lines)
    strong=sum(s.count(long)==1 for s in lines)
    if len({s for s in lines if merged in s})<4:return
    if g.word in SPOKEN_LINK:
        if (n<10 or strong<7 or min(g.left,g.right)<2 or gap<5. or
                votes.get(g.word,[0,0,0])[1]<7 or any(k!=g.word for k in votes)):return
    if min(g.left,g.right)==1:
        # The external draft may also have a defect one syllable away.
        # Require an extended match on the intact flank. Leave any other
        # difference in the submitted draft completely untouched.
        if (len(g.word)<2 or site[-1]<9. or n<11 or gap<9. or
                votes.get(g.word,[0,0,0])[2]<8):return
    elif n<9 or strong<5:return
    return n,strong,gap


def examine(editor,rec,pcm,listener,text,heard,trace):
    if (not getattr(editor,'early',None)or not hasattr(rec,'models') or not 1600<=len(pcm)//32<=21900
            or any(trace.get(k)for k in PROTECTED)):return
    if trace.get('manual') and not any(trace.get(k) for k in ('boundaryRead','localSeam')):return
    g=propose(text,heard)
    if not g:return
    track=listener(pcm)if listener is not None else editor.acoustic(rec.models,pcm)
    if not align(track,g):return
    def run(tap):
        import sonicpack19
        reader=sonicpack19.get(tap,editor)
        early,chars=reader.read([pcm])[0]
        site=locate(track,early,chars,reader.symbols,g)
        if not site:return
        lo,hi,_,gain=site
        if trace.get('manual') or trace.get('reviewMs'):
            a,b=trace.get('reviewMs',(0,0))
            if lo<a or hi>b:return
        proof=certify(tap,reader,pcm,g,site)
        if not proof:return
        n,strong,gap=proof
        multi=int(len(g.word)>1)
        return g.out,dict(review=1,detected=1,possibleMulti=multi,agreement=3,accepted=1,
                     added=len(g.word),multi=multi,lexicalSeam=1,boundaryRead=1,
                     reviewMs=[max(0,lo-320),min(len(pcm)//32,hi+320)],muteControls=5,
                     structuralSpoken=int(g.word in SPOKEN_LINK),
                     dualGain=round(gain,3),controlLoss=round(gap,3),localVotes=n,joinedContext=strong)
    return editor._listen(rec.models,run)

