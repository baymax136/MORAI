"""Reversible spoken cleanup in long dictation, confined to one sentence at a time.

Line boundaries never serve as evidence for a revision. Every candidate
is extracted from the unedited input. Never borrow text or speaker roles
from adjacent lines. A competing amendment anywhere defers the edit.
"""
import re

# Include the original terminator, but no newline or following whitespace.
UNIT=re.compile(r'[^。！？?.!；;\r\n]+(?:[。！？?.!；;]|(?=\r|\n|$))')
AMEND=re.compile(r'不对|说错|口误|改成|换成|重来|重新说|改到|更正|改为|改回|还是用|推翻|收回|刚才那句|当我没说|别改|不算|原来那|照旧')
RETRACT=re.compile(r'撤回|再想想|不一定|别动|后悔|刚才的|打个比方|前面的|最开始的|前一种|上面的|前面说的|后面说的|也就是说|'
                    r'另一种|两种|两个都|第一版|两版|刚刚说的|另一个|上一个|还不确定|待定|口述稿|名字|说法|原话|复述|照搬|照读|'
                    r'别删|还有人|分角色|分开说|别合并|保持原|故意|学着说|还没定|改过|为准|别着急|问问|别当真|暂时|算了|先不|先别|没变|待确认')
SLIP=re.compile(r'(?:，|,)[呃嗯哦啊哎，, ]{0,5}(?:不对|我说错了|说错了|更正一下|口误)')
# Repetition of lexical predicates and adverbs of degree can be emphatic.
# An incomplete introduction must be followed immediately by its own
# explicit continuation and cannot be an object of a preceding clause.
LEAD=re.compile(
    r'^(?:[嗯呃]，)?(?P<first>(?:我|我们|咱们)(?:觉得|认为|想说|想问|感觉|这次|现在|接下来|准备|刚才|今天|之前|主要是|先把)|'
    r'就是说|我的意思是|接下来我们|这个事情|这个问题|关于这个|比如说)(?P<pause>[，,](?:呃[，,])?)'
    r'(?P=first)(?=[一-鿿]{3,})')
SOFT=re.compile(r'^(?:好|不|对|错|的|了|啊|吧|吗|真|确实|谢谢|一定|特别|绝对|还是|没|这叫|不是)')
CUT=r'[\r\n]'
SPEAKER=re.compile(r'(?:^|[，。！？\r\n])(?:甲|乙|丙|丁|男声|女声|说话人|主持|另一位|另一个人|某某|嘉宾|采访|他答|她答|答道|问道|回答|旁白)[，,：:]')
PROOF=re.compile(r'(?:不对|啊不|呃不|不，|说错|更正|口误|改成|改为|换成|别|算了|转述|未|并非|除非|否则|要么|后者|前者|保留|改变|就这样|仍然|依旧|确认|反悔|撤销|反对|原计划|还没|还是|似乎|也许|大概|再定|之前定|[？?])')


BOUNDARY_QUESTION=re.compile(r'(?:行不行|好不好|对不对|可以不|有没有.{0,8}|要不要.{0,8}|会不会.{0,8}|是不是.{0,8}|收到没|到没|到了没|[吗嘛吧呢么呀])(?:[。！!])?$')
ATTRIBUTION=re.compile(r'讲述|讲过|叙述|口述的|听来的|举个例子|故事里|别人|台本|剧中|照实|原文|重叠的字|声音|说着|[问答]完|前[面一句段]{1,3}的?话|之前的[话字]|别.{0,6}省|字面|按照.{0,6}(?:写|记|说|念)|一个字.{0,3}[少改漏]|修改意见|模仿|接着说|分饰|角色|一人一句|发言人|引述|引用|例句|造句|题干|原句|这段话|算数|才算|一起[写记留]|照[着样]|录[下好完着]|第一(?:次|种|个)|(?:上|前|下|后)面那|那[句段]话|(?:他|她|有人|另外|刚才|也|还).{0,4}(?:说[了过完]|说一句|讲了)|不作修改|还原|旁人|开口说|原本的话|纠结|没想好|两种意见|不同意见|两人|二人|分别说|接话|打断|停一下|拒绝|不[能许]改|照抄|逐[词句字]|不用.{0,6}动|再三|不要变|不要改|不要省')

def occupied(t,flow):
    import respect19,named19
    if named19.disputed(t):return True
    # Detect instructions straddling a newline as well as ordinary prose.
    for s in (re.sub(CUT,'。',t),re.sub(CUT,'',t)):
        if (any(k.search(s)for k in (flow.IDENTITY,flow.PERFORMANCE,flow.MENTION,flow.PRESERVE,flow.HISTORY,flow.LITERAL,
                flow.FORBID,flow.VERSIONS,flow.revise19.SPEAKER,flow.revise19.QUOTE,
                flow.revise19.KEEP,flow.projection19.BOUND,flow.projection19.REFUSED,
                flow.projection19.UNCERTAIN,RETRACT,SPEAKER,ATTRIBUTION,respect19.EXACT)) or flow.reported19.retain(s)):
            return True
    return False


def repetition(t):
    m=LEAD.match(t)
    if not m:return
    key=m['first']
    if t.count(key)!=2 or SOFT.match(t[m.end():]):return
    z=t[:m.start('first')]+t[m.end('pause'):]
    if len(z)<8:return
    return z


def repair(editor,t,unit,flow):
    # Only one, explicit, local change of mind. Require intact punctuation,
    # no competing instruction, no separate question and no cross-turn slot.
    from polish19 import revise
    x=unit[0]
    if not (10<=len(x)<=82 and x.endswith(('。','！')) and len(SLIP.findall(x))==1):return
    if unit.start() and t[unit.start()-1] not in ('。','！','\r','\n'):return
    rest=t[:unit.start()]+'。'+t[unit.end():]
    if (PROOF.search(rest) or AMEND.search(rest) or flow.CONDITION.search(t) or
            flow.INTERROGATIVE.search(t) or flow.CONTRAST.search(rest)):return
    if re.search(r'人说|听说|他说|她说|另一|谁说|你说|建议|以前|从前|还在|继续|混在|误解|猜|转告|说过|可能|应该|名字|叫做|号码',t):return
    if re.search(r'[他她你您]|请|让|替|给|姓|费用|地址|医院|[零一二两三四五六七八九十百千万0-9]{3,}',x):return
    z,h=revise(editor,x)
    if (not h.get('learnedRepair') or not h.get('explicitRevision') or
            h.get('revisionConfidence',0)<.975 or z==x or z[-1:]!=x[-1:] or
            len(z)<5 or SLIP.search(z) or AMEND.search(z)):return
    # Only delete retracted material. No introduced words or reordering.
    it=iter(x)
    if not all(c in it for c in z):return
    return z



WINDOW=re.compile(r'呃|([一-鿿]{1,7})[，,]?(?:呃[，,]?)?\1')
RESPONSE=re.compile(r'答|回话|说话|问|应声|[嘛吗呀呢吧么哦嗯]$|是吧|怎么|行吗|对不对|是不是|可以吗|好不好')
PREVIOUS=re.compile(r'给|拿|要|找|送|转|递|见|问|交|请|调|喊|帮|有|爱|看|让|听|觉得这是')

def local(editor,x,flow,budget):
    if len(x)<20 or not WINDOW.search(x):return
    punct=[-1]+[i for i,c in enumerate(x)if c in '，,']+[len(x)]
    chosen=set()
    changes=[]
    for site in WINDOW.finditer(x):
        l=next((i for i in range(len(punct)-1) if punct[i]<site.start()<=punct[i+1]),None)
        if l is None:continue
        for before,after in ((1,2),(0,2),(1,1),(0,3)):
            j,k=punct[max(0,l-before)]+1,punct[min(l+after,len(punct)-1)]
            if ((j,k) in chosen or k-j<9 or k-j>64 or j==0 and k==len(x)
                    or site.end()>k-2 or not budget[0]):continue
            chosen.add((j,k))
            t=x[j:k]
            if flow.veto(t) or not flow.CANDIDATE.search(t):continue
            budget[0]-=1
            plan=flow.predict(editor,t)
            if plan.score<.975:continue
            change=flow.apply(t,plan)
            if not change or sum(change[1])!=1:continue
            roles=plan.groups
            n=next(i for i,(kind,a,b)in enumerate(roles)if kind==flow.OUT)
            _,a,b=roles[n]
            r=roles[n+1+int(roles[n+1][0]==flow.CUE)][1]
            if min(plan.confidence[a:r+1])<.925:continue
            if t[:a]+t[r:]!=change[0]:continue
            start=j+a;end=j+r
            old=x[start:j+b]
            left=x[:start];right=x[end:];pause=x[j+b:end]
            if len(right)<3 or '嗯'in x[start:end] or RESPONSE.search(left[-8:].rstrip('，,')):continue
            if change[1][0]:
                if not flow.hesitation(left,old,pause,right):continue
            else:
                if not flow.echo(left,old,pause,right):continue
                if PREVIOUS.search(left[-3:]) and old[0]in '我他她你它咱':continue
            changes.append((start,end,change[1]))
    if not changes:return
    changes=sorted(set((i,j,*counts)for i,j,counts in changes))
    if len(changes)>3 or any(a[1]+2>b[0]for a,b in zip(changes,changes[1:])):return
    y=x
    for i,j,_,_ in reversed(changes):y=y[:i]+y[j:]
    if re.search(r'[，,]{2}|^[，,。！、]',y) or len(y)<.75*len(x):return
    return y,(sum(p for _,_,p,_ in changes),sum(q for _,_,_,q in changes))


def project(editor,text,context,terms,flow):
    if not (12<=len(text)<=2304 and ('\n'in text or len(text)>94)):return
    if context and (occupied(context,flow) or BOUNDARY_QUESTION.search(context.strip())):return
    if occupied(text,flow) or flow.CONDITION.search(re.sub('[？?]','。',text)):return
    units=list(UNIT.finditer(text))
    if not 2<=len(units)<=72:return
    amendment=AMEND.search(text)
    job=None
    if amendment:
        if context and (PROOF.search(context) or flow.CONDITION.search(context)):return
        source=next((m for m in units if m.start()<=amendment.start()<m.end()),None)
        if not source:return
        corrected=repair(editor,text,source,flow)
        if not corrected:return
        job=source,corrected
    staged=[]
    fill=duplicates=0
    budget=[26]
    for m in units:
        x=m[0]
        if job and job[0] is m:
            staged.append((m.start(),m.end(),job[1]))
            continue
        if not 7<=len(x)<=94 or not flow.CANDIDATE.search(x) or flow.veto(x):continue
        if x.startswith(('嗯','呃')) and m.start()==0 and context and not context.endswith(('。','！')):continue
        if re.search('[？?]|嗯嗯|嗯哼|嘿嘿|呵呵|哎呀|算了',x):continue
        prev=text[max(0,m.start()-25):m.start()].rstrip('\n\r ')
        if BOUNDARY_QUESTION.search(prev) or re.search('说|喊|问|叫|听|答|唱|念|读',prev[-6:]):continue
        if prev and not prev.endswith(('。','！','!')):continue
        y=repetition(x)
        if not y and LEAD.match(x):continue
        if y:
            counts=(0,1)
        else:
            plan=flow.predict(editor,x)
            ok=flow.apply(x,plan)
            if not ok and not context:
                import selective19
                ok=selective19.select(x,plan,flow)
            if not ok:ok=local(editor,x,flow,budget)
            if not ok:continue
            y,counts=ok
        if x.count('嗯')!=y.count('嗯') or len(y)<.65*len(x):continue
        if counts[0] and x.startswith('呃') and prev and not prev.endswith('。'):continue
        fill+=counts[0]
        duplicates+=counts[1]
        staged.append((m.start(),m.end(),y))
    if not 1<=len(staged)<=20:return
    result=text
    for i,j,y in reversed(staged):
        result=result[:i]+y+result[j:]
    if (result==text or re.findall(CUT,result)!=re.findall(CUT,text)
            or flow.term_change(text,result,terms)):return
    return result,dict(flowPreview=1,flowPassage=1,flowRepeat=duplicates,flowFiller=fill,
                       explicitRevision=int(bool(job)),learnedRepair=int(bool(job)),flowUnits=len(staged))


def opening(editor,text,context,terms,flow):
    """The same unfinished introduction is possible in a short utterance.

    A standalone speaker label, direct question, previous question, expressed
    disagreement or a competing revision invalidates the interpretation.
    Keep the second, complete introduction exactly as the speaker said it.
    """
    m=LEAD.match(text)
    if not m or len(text)>94 or context or occupied(text,flow):return
    if PROOF.search(text) or AMEND.search(text) or re.search(r'[!?！？；;]|强调|认真|务必|绝对|真的|我要说|故意|其实是|无论如何|当然|根本|确实|没错|尤其',text):return
    if len(list(UNIT.finditer(text)))!=1 or BOUNDARY_QUESTION.search(text):return
    right=text[m.end():]
    if not re.match(r'[一-鿿]{4,}',right) or re.match(r'我|我们|咱们|就是|也|和|又|也许|说|说过|什么|怎么|对|呀|吧|还|但|问|嘛|只|再|等|第二|才',right):return
    y=repetition(text)
    if not y or len(y)<.65*len(text) or flow.term_change(text,y,terms):return
    return y

