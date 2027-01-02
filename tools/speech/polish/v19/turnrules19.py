"""Constrain the optional edit-plan transformer to a single repair.

A wrong parse must not become an instruction. The ordinary transcript is
never passed through the planner. Plans can only reuse the speaker's own
words, including all postposed restrictions and reasons.
"""
from dataclasses import dataclass
from itertools import groupby
import re
import numpy as np
from turnspan19 import (KEEP,OUT,CUE,NEW,REASON,TRAIL,DIRECT,MULTIPLE,REPEAT,
                        IMPLICIT,log_scores,render,SPACE)
import revise19 as rr
import spoken19
import projection19
from audio18 import clean

BOUND=r'[,，。!！；;、 ]'
FILL=r'[诶啊呃哦嗯哎呀唉欸哟噢]{0,4}'
DIGIT=r'[零一二两三四五六七八九十百千〇0-9]'
UNIT=r'份|件|批|支|遍|张|次|层|款|间|段|期|组|座|号|周|天|个月|岁|轮|名|本|家|个|人|台|页|位|只|辆|瓶|吨|排|块|杯|分钟|小时|点|条|箱|袋|卷|双|套|班|公斤|趟'
AMOUNT=re.compile('('+DIGIT+'{1,6})('+UNIT+')')
FORBID=re.compile(
    r'[\r\n\t\[\]《》()（）“”:"：;；@|\\/#%￥$]|https?|帐号|卡号|手机号|编号|序号|'
    r'等.{0,8}(?:确认|批准|回复|点头|核实)|协议|法务|别用|别整理|跟上面没关系|原本说|当初说|订单|银行卡|收款|扣款|扣费|撤销|删除|转发|签署|投资|授权|汇款|转账|付款|'
    r'批准|疫苗|接种|病历|医疗|医嘱|诊断|体检|注射|输液|处方|用量|输血|血型|服用|症状|病情|手术|药|密码|验证码|口令|账户|账号|身份证|门禁|车牌|密钥|金额|'
    r'账单|退款|定金|利率|合同|收据|真名|签名|收件|收货|拨打|紧急|支付|验证码|'
    r'毫[克升]|血压|剂量|元钱|块钱|万[元块]|美元|人民币|删除|停机|关机|开机|'
    r'邮件|微信|发群|群发|发送|发给|发到|下单|解锁|房号|门牌|转交给|抄送|'
    r'[零一二两三四五六七八九0-9]{5,}|[零一二两三四五六七八九十百千万0-9]+[块元]|'
    r'录音|练习|朗读|停顿|照念|照原|原文|逐句|说一遍|假设|如果说|假如说|怎么说才|'
    r'台下|有人喊|照实|记录|记下这|字面|示范|模仿|这句话|保留|原封|念出|他说|她说|'
    r'小[一-鿿]说|师傅说|老师说|对方|[我你他她](?:刚才|当时)?说的那|他们说|她们说|'
    r'别[改动换]|要不要改|可不可以改|还没决定|两个都|都没错|也是对的|都不用改|'
    r'不是不|没说错|没有.{0,3}说错|不对劲|口误吗|并非|并不是|但不是|而不是说|'
    r'相反|依然是|不管|要么|一边.{1,12}一边|前者|后者|故意|前面那句|表演给|'
    r'建议是|提议是|原来是|现在是.{0,14}原来|只是例|举个|举例|别混|别弄混|不要混|换句话说|'
    r'先别|没确定|等通知|等消息|看情况|可能还是|还要看|不一定|记不清|不确定|都可|都行|'
    r'未定|选项|再等等|我再问|改不改|前后两|假如我|如果我|(?:第[一二三]个|另一[个人])说')
NEG=re.compile(r'没|无须|不|禁止|千万|必须|只准|别|未|仍然|依然|不能|仅限|是否|不可|严禁|还是|或者|否则|要是|假如|如果|除非|只要|才会|明明')
ABORT=re.compile(r'或者|如果不对|这不对|这条|不对吧|反过来|不对吗|等我|先别|别再|不是说|也不是|你说|他说|她说|从前|不一定|原计划|下次再|照旧|不算数')
SLIP=re.compile(
    r'(?:[我嘴刚才一下又]{0,6}(?:说|记|看|想|听|念|讲|读|写|算|拿|报|数|弄|搞|叫|指|讲|传达)(?:成|得|的)?(?:错|反|混|岔|颠倒|早|晚|串)了?|'
    r'口误|更正一下|说的不算|[我刚才]{0,4}嘴瓢了?|[我刚才]{0,4}记反了?|顺序[说讲]?反了|[我刚才]{0,4}忘了)')
RESET=re.compile(
    r'^(?:[诶啊呃哦嗯哎呀唉欸哟噢]{1,3}不(?:对|是)?|不对(?:不对)?|不不是啊?|不是不是|不是|对不起|不好意思|不|'
    r'等一下|等下|等会儿?|等等|稍等|等一等|我刚才口误|刚刚口误|[我刚才]{0,5}口误|[哎啊哦]对不起)')
CHANGE=re.compile(
    r'(?:还是|那就|换一下|换成|换到|改成|改到|改为|改|换|应该说是|应该是|应该说|最后还是|最后选|最后|最后定|'
    r'我是说|我说的是|我指的是|就是|就是那个|就是这个|那还是|用|选|就要|最终|最终还是|最后决定|干脆|就是用|'
    r'是|就|是那个|确定是|还是改成|还是换成|还是改|就用|就选|准确的是|是这个|确切地说|准确说)')
PRONOUN=re.compile(r'我|你|他|她|您|咱|谁')
ATTR=re.compile(r'(?:[我你他她咱您](?:们)?的|另一个人|给[我你他她您]|分别|两边|双方|另一位)')
END=re.compile(r'(?:因为|所以|然后|但是|虽然|还有|如果|不|就|也|应该|看来|大家|是|还是|以后|的话|前面|你看|说明|一般|怎么|可能|这次|那次|上次|忘了)$')
PUNCT='，。, 、!！'
PARTICLES='啊吧嘛呀呐呢哈啦哎哦噢嗯呃'
BAD_LINK=re.compile(r'[?？；;:：]')


@dataclass(frozen=True)
class Plan:
    mode:int
    tags:tuple
    score:float
    minimum:float
    groups:tuple
    confidence:np.ndarray


def estimate(text,mode,prob,tags,conf):
    groups=[]
    a=0
    for k,g in groupby(tags):
        n=len(list(g))
        groups.append((k,a,a+n))
        a+=n
    if len(tags)!=len(text) or len(conf)!=len(text) or a!=len(text):
        raise ValueError('Mismatched plan')
    return Plan(mode,tuple(tags),float(prob),min(map(float,conf)),tuple(groups),np.asarray(conf))


def predict(editor,text):
    label,tags=log_scores(editor.score('turn',text))
    pred=int(label.argmax())
    return estimate(text,pred,np.exp(label[pred]),tags.argmax(1).tolist(),np.exp(tags.max(1)))


def avoid(text,initial):
    if not isinstance(text,str) or not 7<=len(text)<=94:return True
    meta=initial[1]
    if any(meta.get(k) for k in ('keepRecord','verbatim','disputedIntent','reported','spokenTime')):
        return True
    return any(p.search(text) for p in (rr.SPEAKER,rr.KEEP,rr.QUOTE,spoken19.QUOTED,spoken19.MISTAKE,FORBID,projection19.BOUND,
                                        projection19.REPORTED,projection19.UNCERTAIN,projection19.REFUSED))


def result(value,plan,mode,**flags):
    return value,dict(explicitRevision=1,spontaneous=1,editPlan=1,planType=mode,
                      planScore=round(plan.score,5),planMinimum=round(plan.minimum,4),**flags)


def safe(word):
    return (1<=len(word)<=16 and not re.search('[，。！？?,!；;、 ]',word)
            and not NEG.search(word) and not re.search('[a-zA-Z]',word)
            and not END.search(word) and word not in ('这','那','嗯','啊','呃','哦','这个','那个'))


def parts(text,t):
    return [text[a:b]for k,a,b in t]


def link(cue,stage=0):
    """Require a complete marker. A long opaque clause cannot be a marker."""
    if len(cue)>19 or BAD_LINK.search(cue) or ABORT.search(cue):return
    raw=cue.strip(PUNCT)
    if stage==1 and not raw:return 'pause'
    if not raw:return
    flat=raw.replace('，','').replace(',','').replace('。','').replace(' ','')
    core=flat.lstrip('诶啊呃哦嗯哎呀唉欸哟噢')
    if stage==1 and not core and len(flat)<=3:return 'pause'
    if not core:return
    if stage==1 and re.fullmatch('(?:先)?(?:改为|改成|换成|改乘|改到|改|还是|就选|应该是|是)',core):
        return 'middle'
    if stage==2 and (CHANGE.fullmatch(core) or SLIP.fullmatch(core)):
        return 'resume'
    if stage==2 and re.fullmatch(r'又想了想还是|又想了一下还是|还是|我想想还是|算了还是|确定好了就|再想想还是|我想起来了是',core):
        return 'resume'
    if flat!=core and re.fullmatch('(?:还是(?:改|换|换成|改成)?|最终|干脆|最后还是|换成|换到)',core):
        return 'choice'
    intro=RESET.match(flat) or RESET.match(core)
    rest=(flat if intro and intro.string==flat else core)[intro.end():] if intro else core
    kind='clear'
    if intro:
        signal=intro[0]
        if signal in ('等一下','等下','等会儿','等会','等等','稍等','等一等'):
            kind='wait'
        elif signal in ('不是','不'):
            kind='neg'
        elif signal.endswith('不是') and '不是说'in flat:return
    else:
        kind='slip'
    rest=rest.lstrip(PARTICLES)
    if (v:=SLIP.match(rest)):
        rest=rest[v.end():].lstrip(PARTICLES)
        kind='slip'
    elif not intro:
        return
    if rest and not CHANGE.fullmatch(rest):return
    if kind in ('neg','wait') and not rest:return kind
    return 'clear' if kind!='slip' else kind


def shared(a,b):
    i=j=0
    while i<min(len(a),len(b)) and a[i]==b[i]:i+=1
    while j<min(len(a),len(b))-i and a[-1-j]==b[-1-j]:j+=1
    return i,j


def held(text,begin,end):
    """Attribution and delayed constraints apply to the entire local clause."""
    left=text[:begin]
    right=text[end:]
    if (re.search(r'(?:要是|假如|除非|如果|只要).{1,24}[，,。]',left) or
            re.search(r'[既没不无]有?.{0,7}就算',left)):return True
    if rr.WAIT.search(text) or rr.CONTRAST.search(text) or '?'in text or '？'in text:return True
    if re.search(r'不对[^，,。]{0,2}(?:就|也|先)|(?:以下|上面|刚才)的话|原先的|还是原来|不改|[别没不]再改|'
                 r'不[想要对能该用许会]|并不|还不|不是|未必|要么|但(?:是)?|都得|其实|分别|各自|前一个|还有[两一]|[说讲道喊读念]的是|记的是|先等等',left[-16:]):return True
    if re.match(r'(?:的?(?:意思是|那个是|那个不|那个也)|不是|不对|才对吧|就算|不行|也行|就行吗|都不|要么|'
                r'[,，。]?(?:都|又(?:是|要)|或者|两个|还没定|也不|都没|不[对行是]|第二个|要不|可以吗|能不能|但是|除非|要是|待定|暂定|不是|如果))',right):return True
    return False


def cue_boundary(c):
    return bool(c and (c[0]in PUNCT or c[0]in PARTICLES+'诶欸唉') and not re.search('[？！?;；:：]',c))


def compatible(a,b,moved,prefix,rest):
    """Preserve common noun, modifier, count and classifier boundaries."""
    a=a.rstrip('吧呀啊嘛')
    if a==b.rstrip('吧呀啊嘛') or not safe(a) or not safe(b) or not clean(a) or not clean(b):return False
    if PRONOUN.search(a+b) or ATTR.search(a+b):return False
    if re.search(r'(?:所以|因为|我觉得|还有|不然|好像|答应|刚才|怎么|另外|可能|其实|大概|麻烦|等到|另一个|那个|这个|上次|这次|之前|过去了|原来|本来|只要|为什么|说了|不同|一起|通知|应该|完全|明天再|今天再)',a+b):return False
    if re.match(r'^(?:他|你|我|等|听|看时间|看情况|现在|都|先别|先不|要是|一共|都是|前面|这次|帮我|另外|明天再|后面|说明|还是|当时|下次|上次|已经|每个)',b):return False
    if b[0]in PARTICLES or a[0]in PARTICLES or re.fullmatch(r'[几多少零〇一二三四五六七八九十两0-9]{1,4}',a+b):return False
    if re.search(r'(?:[上下前后]午|晚上|下周|这周|今晚|明天|今天|早上|星期.|周.)$',prefix) and re.match('周|今天|明天|后天|星期|[上下]午|晚上|早上',b):
        return False
    if len(a)>2*len(b)+2 or len(b)>2*len(a)+3:return False
    if len(b)<2 and not (len(a)==1 and moved):return False
    if rest and re.match('[一-鿿]',rest) and not re.match('吧|的|哈|呀|啊|嘛|呢|啦|就|了|再|以后|之前|之后|去|才|到|时|上|在|用|做|要|点|号',rest):
        return False
    # A shared host in 'use X + verb + two units ... use Y + verb'
    # is evidence that both the verb and quantity are still required.
    na=[v[1]for v in AMOUNT.findall(a)];nb=[v[1]for v in AMOUNT.findall(b)]
    if na or nb:
        if na!=nb:return False
    if a[-1]=='的' and b[-1]!='的' and a[-2:] not in ('买的','要的','订的'):return False
    if a[0]in '用拿照按靠给从让到去做开问报走写买见约去穿拿为叫带留搬' and not (a.endswith('的') and b.endswith('的')) and len(a)>2 and not moved:
        if a[0]!=b[0] and a[0] not in b[:3] and not b.startswith('先'):return False
    if a[-1]in '见开回来领走吃去说订上给课时班睡层张遍件份站趟排门楼师号点天场房' and not moved and a[-1]not in b:
        i,j=shared(a,b)
        if i+j<2:return False
    if (moved and (len(moved)>9 or re.search('[，,。？!?；;]',moved) or NEG.search(moved)
               or PRONOUN.search(moved) or moved in b or b[-1]==moved[0])):return False
    if moved and AMOUNT.search(moved) and AMOUNT.search(b):return False
    return True


def _repair(text,plan,initial):
    if plan.mode not in (DIRECT,MULTIPLE,REPEAT) or plan.score<.82 or plan.minimum<.49:return
    blocks=list(plan.groups)
    if not blocks:return
    begin=0
    end=len(text)
    if blocks and blocks[0][0]==KEEP:begin=blocks.pop(0)[2]
    if blocks and blocks[-1][0]==KEEP:end=blocks.pop()[1]
    prefix=text[:begin];rest=text[end:]
    if held(text,begin,end) or BAD_LINK.search(text[begin:end]) or not blocks:return
    if (initial[1].get('negationPreserved') or initial[1].get('unresolvedScope'))and not prefix:return
    roles=''.join('KOCLRZ'[k]for k,_,_ in blocks)
    # K keep, O old, C marker, L last, R explanation, Z complement
    match=re.fullmatch('OZ?(CO){0,2}C(RC)?LC?',roles)
    if not match:return
    typed={k:[text[a:b] for j,a,b in blocks if k==j]for k in (OUT,CUE,NEW,REASON,TRAIL)}
    (last,)=typed[NEW]
    former=typed[OUT]
    moved=''.join(typed[TRAIL])
    note=''.join(typed[REASON])
    cues=typed[CUE][:]
    post=marker=''
    if roles.endswith('LC'):
        post=cues.pop()
        if not cue_boundary(post) or not (SLIP.fullmatch(clean(post)) or not clean(post) and note and cues[-1].endswith(('换','改','改成','换成'))):return
        if not clean(post) and note:rest=post+rest
    if not all(cue_boundary(c) for c in cues):return
    if any(NEG.search(v)or not 1<=len(v)<=16 for v in former+[last]):return
    printed=render(text,plan.tags)
    if not printed or printed==text or len(printed)<4:return
    # Require a full, single explanation, never a fragment of an argument.
    if note:
        if not (2<=len(note)<=16 and link(cues[-1],2) or 2<=len(note)<=16 and not clean(cues[-1])):return
        if (not re.search('了|不|没|有|需要|还要|还得|堵|封|满|消毒|起雾|要去|要送|休息|休假|放假',note) or
                 re.search('[，,。！？；、;]|应该|好像|可能|是说|还没定',note) or note.endswith(('是','给','到','算'))):return
        if not(link(cues[-2]) or re.fullmatch(FILL,clean(cues[-2]))):return
        if not link(cues[-1],2) and not SLIP.search(clean(cues[-2])) and not link(cues[-2]):return
        signal='reason'
        cues=cues[:-2]
    else:
        marker=cues.pop()
        signal=link(marker,2 if len(former)>1 else 0)
        if not signal and post and re.fullmatch(FILL+'是',clean(marker)):signal='slip'
        if not signal or signal=='pause':return
        if signal in ('neg','wait'):
            if not (signal=='neg' and re.search('不[，,。]',marker)and plan.minimum>=.91
                    and sum(shared(former[0],last))>=1):return
        if signal=='choice' and (plan.minimum<.91 or '还是'not in marker):return
    if not clean(prefix) and not (len(former)==1 and former[0][0]==last[0]):return
    if len(former)>1:
        if len(cues)!=len(former)-1 or any(not link(z,1)for z in cues):return
        repeated=all(x.rstrip(PARTICLES)==former[0].rstrip(PARTICLES)for x in former)
        if repeated:
            if not all('不是'in v for v in cues) or not re.search(r'是|说|指',clean(text[begin:end])):return
        elif any(link(z,1)=='pause'for z in cues):
            if not (plan.minimum>=.8 and (all(sum(shared(x,last))>=1 for x in former) or len(former)==2 and plan.mode==MULTIPLE and sum(shared(former[0],last))>=2 and plan.minimum>.95 and '干脆' in marker) and signal in ('clear','resume','slip')):return
        elif not all(link(z,1)in ('middle','clear','slip','neg')for z in cues):return
        if last in former or len(set(former))>1 and (signal=='middle' or plan.mode!=MULTIPLE):return
        if any(v.rstrip('吧呀啊嘛')==last for v in former):return
    if not compatible(former[0],last,moved,prefix,rest):return
    import grammar19
    newprefix=grammar19.agreement(prefix,former,last)
    if newprefix is None:return
    changed_unit=newprefix!=prefix
    prefix=newprefix
    dated=grammar19.day_phrase(prefix,former[0],last,rest)
    if not dated:return
    carried_day=dated!=last
    if (carried_day or changed_unit) and (len(former)>1 or note or signal not in ('clear','slip')):return
    last=dated
    if prefix.endswith('从') and last.startswith(('走','从','改走')):
        if former[0].endswith(('绕','走','进')):prefix=prefix[:-1]
        else:return
    if prefix.endswith(('把','给','在','从','到','要','选','请','跟','让','交','叫')) and last.startswith(prefix[-1]):return
    if moved in ('啊','呀','吧','嘛') and rest.startswith(('吧','就','嘛','啊','呀')):moved=''
    printed=prefix+last+moved+('（'+note+'）' if note else '')+rest
    if any(not safe(v)or PRONOUN.search(v)for v in former[1:]):return
    if any(v in printed for v in (' ，','，。','。。','，，','、，','的的','了了','吧吧','是是','的吧的','给给','到到','去去','才才') if v not in text):return
    if plan.minimum<.69 and not (note and plan.minimum>.5 and sum(shared(last,former[0]))>=1 or len(former)>1):return
    if initial[0]!=text:
        prev=clean(initial[0]);now=clean(printed)
        if prev==now:return
        has_tail=moved.strip(PARTICLES) and moved not in initial[0] and clean(printed.replace(moved,'',1))==prev
        multi=len(former)>1 and last in prev and any(v in prev and v not in now for v in former[:-1])
        if moved in ('电话','手机','车','门票','地铁','机器','房间','位置','东西','时间') and last.startswith(('坐','叫','打','开','用','乘','选','联系','换')):return
        if not (has_tail or multi or post and former[0] in prev and last not in prev):return
    return result(printed,plan,'staged' if len(former)>1 else 'explicit',movedComplement=int(bool(moved)),
                  reasonKept=int(bool(note)),multiStage=int(len(former)>1),grammarAgreement=int(changed_unit),calendarKept=int(carried_day))


def tight(plan,i,j,role,threshold=.68):
    if i>=j or i<0 or j>len(plan.tags):return False
    return sum(plan.tags[v]==role and plan.confidence[v]>=.56 for v in range(i,j))>=threshold*(j-i)


def narrow(text,plan):
    """A noun is immediately restated with one more restrictive modifier."""
    if plan.mode not in (REPEAT,IMPLICIT) or plan.score<.84:return
    # Require a single referent. Parallel lists and contrast are ambiguous.
    if re.search(r'都要|也有|两个|分别|两种|对比|一类|一共|还有|以及|之类|各[一有]|两家|也要|各位|或者|选[项择]|不同的|并列|他俩|还有一',text):return
    for junction in re.finditer('，(?:呃，|嗯，|啊，|那个，|就是，)?|、',text):
        i,j=junction.span()
        if not 2<=i<len(text)-2:continue
        pre=text[:i];post=text[j:]
        for size in range(min(i,10),1,-1):
            a=pre[-size:]
            if not re.fullmatch('[一-鿿]+',a)or not safe(a)or not tight(plan,i-size,i,OUT):continue
            if len(a.rstrip(PARTICLES))<2 or re.search(r'[一二两三四五六七八九十零的是有要说会去做来又也或和跟跟想给把被让可到时就如果]|[他我你它她这那几每个]',a):continue
            if i>size and plan.tags[i-size-1]==OUT:continue
            if i>size and pre[-size-1] in '和与或、':continue
            if a[-1]in PARTICLES or pre[:-size].endswith(('一些','那种','这种')):continue
            for k in range(2,5):
                b=post[:size+k]
                if len(b)!=size+k or not safe(b) or not tight(plan,j,j+len(b),NEW,.58):continue
                if post[len(b):len(b)+1] and post[len(b)] in '、和与或都也各':continue
                if post[len(b):len(b)+3] in ('也有','也要','都有','都要','的话'):continue
                left,tail=shared(a,b)
                if left+tail!=len(a) or tail<2 or left==1:continue
                # A prefix just somewhere nearby can belong to another
                # noun. Require an immediate determiner, never a loose
                # common tail of two clauses.
                border=pre[:-size]
                if left==0 and not re.search(r'(?:这[个张只份本家]|那[个位张份本家]|一[个位张只本份家]|找|拿到|需要|加入|拿出|拿着|买|所用的|就是|用的|用上|作为|担任|获[得取]|叫做|送来|订了|参加|领到|提交|通过)$',border):continue
                if left>0 and not re.search(r'(?:[，。]|由|给|到|让|找|看|参加|那个|这个|一[张个套家]|委托|交给|邀请|提供|考察|请|去|聘请|准备|属于|报名|担任|拿到|加入|作为|申请|获得|领到)$',border):continue
                if re.search('然后|在|好像|很|需要|了|的|以后|之前|之后|关于|所以|先|按照|问题是|用来|不能|就会',a+b):continue
                if len(a)<2 or re.search('^(要|应该|去|先|培养|需要|负责|进行|完成|派人|努力|准备|开始|现在|按时|提前|平时|之前|眼前|面前|直接|从前|后来)',b):continue
                if junction[0]=='、'and not (left>=2 and tail>=2 and '、'not in pre+post):continue
                add=b[left:left+k]
                if (not re.fullmatch('[一-鿿]+',add) or re.search(r'[一二三四五六七八九十个件批也有要去买进或和到都从就给想我是人他的可她该这谁第不每更如那两又]',add)
                        or add in a or PRONOUN.search(a+b) or b in pre):continue
                if re.search(r'(?:前面|上次|以前|上回|后面|看到|不同|另一|一些|各|那一|一批|这[一两])$',pre[:-size]):continue
                if post[len(b):].startswith(('的','是','比','也','还','和','与','都','有','不','或者','还是')):continue
                y=pre[:-size]+post
                if not clean(pre[:-size]) or y==text:continue
                return result(y,plan,'narrow')


def resumed(text,plan):
    """An interrupted predicate with exactly repeated left and right anchors."""
    if plan.mode!=IMPLICIT or plan.score<.86:return
    for i,j,k in ((a,b,c)for (q,a,b),(p,_,c)in zip(plan.groups,plan.groups[1:])if q==OUT and p==NEW):
        old,new=text[i:j],text[j:k]
        if not 6<=len(old)<=18 or not 6<=len(new)<=18 or old==new or not tight(plan,i,j,OUT,.94) or not tight(plan,j,k,NEW,.94):continue
        a,b=shared(old,new)
        if a<2 or b<3 or a+b>=min(len(old),len(new)):continue
        if not re.fullmatch('[一-鿿]+',old+new) or not re.search(r'^(?:应该|可能|已经|就是|需要|可以|要去|是在|这[个方]|之后|的时候|的问题|这边|开始|之前)',old[-b:]):continue
        if re.search(r'[一二两三四五六七八九十零每各]|分别|有的|一个|都有|还有|另外|以及|或者',old+new) or PRONOUN.search(old+new) or NEG.search(old+new):continue
        if any(len(v)-a-b not in (2,3,4) for v in (old,new)):continue
        if not text[k:]or text[k]in SPACE:continue
        return result(text[:i]+text[j:],plan,'parallel')


def repeated(text,plan):
    """Require explicit retraction of the same phrase, not an A/B contrast."""
    if plan.mode!=REPEAT or plan.score<.87 or rr.WAIT.search(text):return
    for m in re.finditer(
        r'(?P<old>[一-鿿]{2,9}?)(?:[呐啊呀嘛]?[，。](?:然后|就是|呃|哎|啊|哦|那个|嗯|，){0,3}(?:我|他|这)?不是(?:那个)?)(?P=old)'
        r'(?:啊|呀|嘛)?，(?:应该是|我是说|我指的是|我说的是|是那个|是这个|就是|是)(?:这个|那个)?(?P<last>[一-鿿]{2,18})',text):
        a=m['old']
        b=m['last']
        if m.start()==0 or not safe(a) or re.search(r'[^一-鿿]|如果|假如|万一|第|不同|反而|还要|一起|必须|还得|你说|觉得|[每各]',a+b):continue
        if re.search(r'[一二三四五六七八九十0-9]+(?:个|位|次|台|张|件|组|点|元|份|天|年|号)',a) or PRONOUN.search(a) or NEG.search(b):continue
        if a in b or a in text[m.end():]:continue
        i,j=m.span('old');k=text.find(a,j,m.start('last'))
        if k<0 or not tight(plan,i,j,OUT)or not tight(plan,k,k+len(a),OUT):continue
        if not any(plan.tags[v]==NEW for v in range(m.start('last'),m.start('last')+2)):continue
        if re.search(r'不[是要想能]$|分别|另外|说过|是说|对比|是要|不要|不要说|例子',text[:i]):continue
        pre=text[:i];post=text[m.start('last'):]
        if not clean(pre) or not clean(post):continue
        # A switch from an NP to a full verbal clause can leave a
        # stranded classifier. Allow only one recoverable verb boundary.
        if pre.endswith('一个') and re.match('(?:找|支|建|设|请|做|拿|选|用|买|订|办|租|开|搭|画|去|重新)',post):
            continue
        if re.search(r'[，。]$|[是有]$',pre)and b.startswith(('就是','因为','所以')):continue
        if re.search(r'对比|一个是|不是.{1,8}而是|两个|只有|只有一个|不同|两种',text):continue
        return result(pre+post,plan,'repeated')



# Request-wide history and quoting policy. This is tested before all optional
# renderers and again on their output. The request may name the earlier value.
HISTORY=re.compile(r'(?:请|按|要|都|也|保持|保有|保留|现场|录音|原始|完整|全程|据实|照常|如实|同步|继续|会议|聊天|通话|口述|照实)(?:现场|这个|这条|原始|整段|这段|详细|完整|全部|逐句|讲话|原话|语音|原本)?(?:记录|实录|录下|原稿|口述稿)'
                   r'|(?:中间|调整|修改|更改|改动|改口|出错|换成|改成|变更|修改前|商议|撤销|纠正|更正|改过|写错|弄错|说错|口误|改过来|前后|改为|先后).{0,13}'
                   r'(?:过程|经过|历史|前后|轨迹|细节|记录|记下来|写下来|也写|都写|也留|还原|都要|都录|原文|也得写|都得写|也记|也要记|都记|都保留|一字不差)'
                   r'|(?:过程|经过|记录|历史|前后两版|原来那句|前后的|原来的?|原文|修改前后).{0,5}(?:也|都|得|要|请|务必|一并|必须|分别){0,3}(?:写清|保留|写上|记下|记清|留下|记录|还原|写出来|说清|讲清|录下|写全|整理出来)'
                   r'|(?:按|照|还是按|保持|遵照)(?:我|原来的|之前的|先前的|当时的|录音的)(?:原文|原句|原话|说法|表达|说过的话)(?:记|录|写|抄|保留|整理)')
PERSIST=re.compile(r'(?:[好哪几俩一二两三四五六七八九十百0-9]{1,5})(?:遍|下|次|层|份|张|杯|圈|趟|页|组|天|小时|分钟|圈|件|份|套|盒|袋|包|箱|段|步|行)$')
MOMENT=re.compile(r'(?:[今明后昨]天|[今明昨][晚夜早晨]|[上下]午|早上|晚上|早晨|中午|晚点|清晨|傍晚|月初|月底|'
                  r'(?:上上|下下|这|上|下|本|当)?(?:个)?(?:周|星期|礼拜)[一二三四五六日天末]|(?:饭|放学|下课|上班|下班)[前后]){1,2}')
USER=r'(?:[你我他她您咱]们?|大家|同事|同学|司机|老[师板]|经理|父亲|母亲|爸爸|妈妈|哥哥|姐姐|弟弟|妹妹|孩子|朋友|助理|家长|[小老][一-鿿])'
ROLE_FLIP=re.compile('(?P<a>'+USER+r')(?P<v>帮着|帮忙|帮|替|给|让|请|陪|带|跟着|送|叫|接|借给|交给|还给)(?P<b>'+USER+r')(?P<x>[一-鿿]{0,15})')
CAUSE=re.compile(r'^(?:[哦啊诶哎嗯呃呀]*)(?=.{3,17}$)(?!.*(?:还是|我想|要不|谁|如果|假如|万一|否则|也许|可能|再说|还没定|不确定|好像|改[成为]|换[成为]|算了|[一二三四五六七八九十]点))'
                 r'[一-鿿]*(?:了|过.{1,4}了?|没空|要加班|不方便|赶不上|太远|有事|要上课|要出差|来不了|下雨|有点挤|没有位置|要开会|上班|放假|太晚|要值班|不够|不行|要带.{0,4}|要去.{1,4}|又来[一两三四五六七八九十几俩].{0,3}|[也还]要[一二三两].{0,2})$')
ORDINAL=re.compile(r'(?:[周第]|星期|礼拜)[一二三四五六七八九十天日末]|'+DIGIT+'{1,6}(?:'+UNIT+')')
FIRST_PERSON=re.compile(r'^(?:[我你咱您]们?|大家|咱们俩|我们俩|麻烦|请|就|让|还是|那就|应该|打算|我想|先|那|是|直接|最好|我记得|这次|你看|换|最后|要|其实|叫|可能|计划|都是|好了|刚才|今天|希望|现在|我们还是|今天下午){0,5}$')


def tail_loss(text,prior):
    """Avoid an accepted shortcut if it silently drops a surviving count.

    This check is an abstention path for an otherwise unverifiable short
    output. It does not create, round or adjust a quantity.
    """
    phrases=re.split('[，,。]',text)
    for first in phrases[:-1]:
        value=PERSIST.search(first)
        if not value or len(first)==len(value[0]):continue
        measure=value[0]
        if (measure not in prior and measure[-1] not in clean(prior) and
                re.search('(?:层数|件数|张数|份数|圈数|时间|时长|遍数|次数|数量|页数|长度|高度|宽度)(?:都|也)?(?:别变|照旧|别改|不[变动]|一样|保持)',text)):
            return True
    return False


def recovered(text,plan,initial):
    """Recover a tail after a repeated head. Check both sides of the join."""
    if plan.mode!=DIRECT or plan.score<.94 or plan.minimum<.74:return
    groups=list(plan.groups)
    spec=''.join('KOCLRZ'[j]for j,_,_ in groups)
    if spec not in ('KOCLK','KOCL','OCLK','OCL'):return
    shift=spec[0]=='K'
    a,b,c=groups[shift:shift+3]
    prefix=text[:a[1]]
    before,marker,last=parts(text,(a,b,c))
    suffix=text[c[2]:]
    if held(text,a[1],c[2]) or not cue_boundary(marker) or link(marker)not in ('clear','slip'):return
    if not safe(before) or not safe(last) or PRONOUN.search(before+last):return
    n=PERSIST.search(before)
    if n and n.start()>=3 and before[:n.start()][-1]==last[-1] and before[0]==last[0] and len(last)>2:
        v=before[:n.start()]
        if AMOUNT.search(v+last) or n[0] in suffix or len(last)<3 or not re.search('^(?:用|拿|按|靠|让|照|给|依照|沿着|根据)',v):return
        if not re.search(r'(?:数|时间|尺寸|遍|层|次|数量|单位)(?:也|都)?(?:别改|别变|照旧|还一样|不[变动]|保持|不改|一样)',suffix):return
        y=prefix+last+n[0]+suffix
        if initial[0]not in (text,prefix+last+suffix):return
        return result(y,plan,'count',movedComplement=1)
    if not prefix or not last or not before or len(before)>12:return
    # A whole replaced action can be followed by evidence that the first
    # action is postponed. It has not been cancelled and must stay visible.
    if (before[:1]in '去拿做看买找' and last.startswith(('先','赶紧','得先','先去','暂时先'))
            and len(before)>=3 and len(last)>=3 and before[-1]in suffix
            and re.search('等.{1,9}再|待会再|回头再|下次再|改天再|晚点再',suffix)):
        return result(prefix+last+suffix,plan,'postpone')


def reversed_arguments(text,plan,initial):
    """Only a verbatim role inversion or a repeated full action is eligible."""
    if (plan.mode not in (DIRECT,REPEAT) or plan.minimum<.67 or plan.score<.94 or initial[0]!=text
            or re.search('吗|么|[?？]|转述|当时[说讲]|要不|或者|谁|打电话|别给|只给|承诺|通知|交钱|欠|借钱|买单|发票|信用|余额|加薪|转钱',text)):return
    groups=list(plan.groups)
    seq=''.join('KOCLRZ'[j]for j,_,_ in groups)
    if not re.fullmatch('K?OZ?CLK?',seq):return
    first=int(seq[0]=='K')
    i,j=groups[first][1],groups[seq.index('L')][2]
    m=seq.index('C');u,v=groups[m][1:];marker=text[u:v]
    if not cue_boundary(marker) or held(text,i,j):return
    prefix,suffix=text[:i],text[j:]
    left,right=text[i:u],text[v:j]
    if NEG.search(left+right) or AMOUNT.search(left+right) or not FIRST_PERSON.fullmatch(prefix):return
    a,b=ROLE_FLIP.fullmatch(left),ROLE_FLIP.fullmatch(right)
    if a and b and a['a']!=a['b'] and (a['a'],a['b'],a['v'])==(b['b'],b['a'],b['v']):
        if not re.fullmatch(FILL+'(?:不|不对|不是|等等|等下|等会儿)?(?:我|把|刚才|刚刚|顺序|人|方向|角色|关系|对象|给|刚|都|讲|弄|说|次序){0,6}(?:反了|颠倒了|搞反了|弄错了|说错了|说反了|讲反了)',clean(marker)):return
        if not a['x'].startswith(b['x']) or PRONOUN.search(a['x']) or len(a['x'])-len(b['x'])>8:return
        if not a['x'] and a['v']in ('跟着','帮着','带'):return
        return result(prefix+right+a['x'][len(b['x']):]+suffix,plan,'inversion',movedComplement=1)
    if first or 'Z'not in seq or not marker.rstrip(SPACE).endswith(('不','不对','不是')):return
    if link(marker)!='clear':return
    a=re.fullmatch('('+USER+')('+MOMENT.pattern+')([一-鿿]{2,6})',text[:groups[first][2]])
    b=re.fullmatch('('+USER+')([一-鿿]{2,6})',right)
    if not a or not b or a[1]==b[1] or a[3]!=b[2]:return
    tail=text[groups[first][2]:u]
    if PRONOUN.search(tail+a[3]) or len(tail)>6 or not re.search(r'^([去来先到]|负责|帮忙)',a[3]):return
    return result(a[2]+right+tail+suffix,plan,'actor',movedComplement=1)


def staged(text,plan,initial):
    """Two corrections around an explanation. Keep the whole explanation."""
    if plan.mode not in (DIRECT,MULTIPLE) or plan.score<.88 or rr.WAIT.search(text) or '?'in text or '？'in text:return
    bits=list(plan.groups)
    shape=''.join('KOCLRZ'[k]for k,a,b in bits)
    if not shape.startswith('KO') or not shape.endswith(('LK','L')) or len(shape)>12:return
    left=bits[1][1]
    last=bits[shape.rindex('L')]
    new=text[last[1]:last[2]]
    prefix,rest=text[:left],text[last[2]:]
    if held(text,left,last[2]) or not safe(new) or PRONOUN.search(new):return
    # Locate only the text between predicted old and new spans. The
    # parser has to account for every part, including the optional tail.
    mid=text[left:last[1]]
    if not 6<=len(mid)<=47:return
    m=re.fullmatch(
        r'(?P<a>[一-鿿]{1,15})[，。](?P<first>[嗯啊呃哦呀哎诶噢]{0,3}(?:不对|不是|不|改为|改乘|改成|换成|换到|改到|改|那就|应该是))'
        r'(?:[，。])?(?P<b>[一-鿿]{1,10})[，。](?:[哎哦嗯啊呃诶噢]{0,2}(?:等等|等下|等会儿?|等一下)?[，。])?'
        r'(?P<reason>[一-鿿]{2,16})[，。](?P<end>干脆|确定是|确认是|最后还是|最终(?:选|要|决定)?|最后(?:还是|选|要|换成|改成)?|还是用|还是选|那就|改为|改成|换成|最后定)',mid)
    if not m:return
    a,b,why=m['a'].rstrip('吧呀嘛'),m['b'].rstrip('吧呀嘛'),m['reason']
    if not (safe(a) and safe(b) and a!=b and b!=new and a!=new and not PRONOUN.search(a+b)):return
    if not tight(plan,left,left+len(a),OUT,.35):return
    if new in mid or new in rest or re.search('前面|以前|刚才|提议|一边|另一个|备选|转述|转告|不要|不对|选择题',why):return
    if CAUSE.fullmatch(why):
        note=why
    elif re.fullmatch(r'我?(?:再|又)?(?:想想|想了一下|看一下|看看|看了看|数了数|算一下|算算|想了想)',why):
        note=''
    else:return
    take=''
    value=new
    q,r,s=(AMOUNT.search(v)for v in (a,b,new))
    op=prefix
    if q or r or s:
        if not(q and r and s and q.start()==r.start()==0 and q[2]==r[2]==s[2]):return
        if q[2]in ('号','人','位','年','天','页','班','轮','条','周') or q[0]==s[0]:return
        take=a[q.end():]
        if take and not (r.end()==len(b) and s.end()==len(new) and len(take)<=7 and not NEG.search(take)):return
        if s.start()!=0 and not re.fullmatch(MOMENT,new[:s.start()]):return
        if AMOUNT.search(take)or PRONOUN.search(take) or '钱'in take:return
    elif a[-1]==b[-1]==new[-1] and len(new)>=2 and plan.minimum>=.7:
        if prefix.endswith(('填','写','订','要','选','用','买','做')) and m['end'].endswith(('选','要')):
            if m['end'].endswith('选')and prefix.endswith('填'):op=prefix[:-1]+'选'
    elif (a.startswith(('坐','搭','骑','乘','开','换乘','乘坐','走','坐上','搭乘')) and
          new.startswith(('坐','搭','骑','乘','开','换乘','乘坐','走','搭乘')) and
          '乘'in m['first'] and b in why and a.endswith(('过去','过来','回去','回来','出发'))):
        if new.endswith(a[-1]):value=new[:-1]+a[-2:]
        elif not new.endswith(a[-2:]):take=a[-2:]
    else:return
    if not clean(op)or re.search('^还是|^也|^另外|^在|^再|^还',value):return
    # A simple thought marker may be omitted. All actual reasons stay adjacent.
    if why and note and len(clean(prefix))<=8 and not re.search(r'(?:如果|要是|只要|因为|哪怕|除非|就|但是|可能|还是|那个|这个|还是|不过|所以)',prefix):
        y=note+'，'+op+value+take+rest
    else:
        y=op+value+take+('（'+note+'）'if note else '')+rest
    if initial[0]!=text and not any(v in initial[0]for v in (new,b)):return
    if any(v in y and v not in text for v in ('了了','，，','给给','要要','了（了','选选','的的','是是')):return
    return result(y,plan,'explained',movedComplement=int(bool(take)),reasonKept=int(bool(note)),multiStage=1)


def repeat_winner(text,plan,initial):
    """An identical count wins only when the speaker explicitly reverts to it."""
    if plan.mode!=MULTIPLE or plan.minimum<.84 or initial[0]!=text or rr.WAIT.search(text):return
    if not re.search('(?:还是|用|保留)(?:之前|原先|原来|刚才|最初)的',text):return
    n='(?:[一两二三四五六七八九十]{1,3})'
    pattern=(r'^(?P<intro>[一-鿿]{1,11})(?P<first>'+n+r'(?P<unit>个|份|件|把|本|袋|种|盒|张|卷|包|组|支|套))'
             r'(?P<tail>[一-鿿]{1,7})，[诶哎啊哦嗯]{0,2}不(?:对|是)?，'+n+r'(?P=unit)，[啊哎诶哦嗯]{0,2}'
             r'(?:不改了?|别改了?|不用改了?|照旧)，(?:还是|就用|用)(?:之前|原先|原来|刚才|最初)的(?P=first)(?P<rest>[，。].*)?$')
    v=re.fullmatch(pattern,text)
    if not v or re.search(r'不|没|药|元|码|价格|钱|账号|电话|投票|证据|发给|撤销|取消|退|合同|付款|申请|你说|原本|密码|地址|姓名|[？?]',v['intro']+v['tail']+(v['rest']or'')):return
    if v['intro'][-1]not in '给拿留买带选准备印装送做要发订领放找搬配安排':return
    if not tight(plan,v.start('first'),v.end('first'),OUT):return
    return result(text[:v.end('tail')]+(v['rest']or''),plan,'revert',multiStage=1)


def correct(text,initial,plan):
    """Proposal selector, called after literal, risk and conversation checks."""
    for branch in (recovered,staged,reversed_arguments,repeat_winner):
        if (v:=branch(text,plan,initial)):
            return v


def decide(text,initial,plan):
    if HISTORY.search(text):return text,dict(keepRecord=1,revisionDeferred=1)
    if plan.score>.74 and not avoid(text,initial) and (v:=correct(text,initial,plan)):return v
    if initial[0]!=text and tail_loss(text,initial[0]):return text,dict(keepRecord=1,revisionDeferred=1,keepMeasure=1)
    if not plan.mode or plan.score<.75 or avoid(text,initial):return initial
    import keepwords19
    if (v:=keepwords19.restart(text,initial,plan)):return v
    if (v:=_repair(text,plan,initial)):return v
    if initial[0]!=text:return initial
    for process in (narrow,resumed,repeated):
        if (v:=process(text,plan)):return v
    return initial


def refine(editor,text,initial):
    if isinstance(text,str) and HISTORY.search(text):return text,dict(keepRecord=1,revisionDeferred=1)
    if 'turn'not in editor.heads.text or avoid(text,initial):return initial
    plan=predict(editor,text)
    proposal=decide(text,initial,plan)
    if 'dialog'not in editor.heads.text or proposal[0]!=text:return proposal
    import dialogrule19
    return dialogrule19.refine(editor,text,proposal,plan)

