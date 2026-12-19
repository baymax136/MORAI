"""Conservative reconstruction of a corrected argument across interruptions.

Used solely in the explicit preview when the first parser abstains. Resolve
overlapping boundaries by verifying the simpler two-clause reading with the
same learned head. Copy the reason or an untouched suffix exactly; a new
fact, negation or participant is never generated.
"""
from collections import Counter
import re
import numpy as np

from audio18 import clean
from spans19 import positions
from reframe19 import SEP,FILL,ORIENT

PUNCT='，,。;；！! '
LEAD='['+FILL+']{0,3}'
CHANGE=LEAD+r'(?:不对|不|我说错了|说错了|搞错了|弄错了|等一下|等等|算了)'
REJECT=re.compile(SEP+CHANGE+SEP)
FINAL=re.compile(SEP+LEAD+r'(?:最后|最终)(?:决定了?|定了?|定下来|就|选定|还是)'+SEP+'?')
DOUBT=re.compile(r'不确定|还在|没定|还没有|如果|要是|否则|万一|除非|再考虑|考虑一下|要不要|想想|或者|'
                 r'也行|都行|也可以|备选|两个都|都要|还是说|你说|意思是说|他说|她说|请问|之前说|也许|可能|'
                 r'原来是|同时|两次|另一个|另外|[？?《》“”‘’<>：:\n]|[A-Za-z0-9]')
OTHER=re.compile(r'给他|给她|替|帮他|如果|也要|别|不要|先|已|目前|可能|也许|大概|除了|刚刚|一边|一起|或者|同时|'
                 r'另外|再换|后面要|等[我你他她]|暂时|其他|只要|算了|作废|不对|没|前面|上次|传到|好像')
VERB=r'(?:挑选|选择|制作|预订|订购|准备|添加|播放|采购|打印|演示|介绍|讲解|改用|采用|换用|安排|保留|装|摆|放|挂|画|拿|带|用|订|借|点|要|吃|买|喝|写|选|讲|听|烧|煮|做|烤|穿|贴|印|留|查)'
LEADING=re.compile(r'^我(?:刚才|刚|一开始|本来|原来|先前|最初)(?:的意思是|想说|想讲|说的是|说要|说|想的是)')
WHY=re.compile(r'因为|怕|会|容易|太[一-鿿]{1,3}$|特别|比较|空间|地方|不够|不方便|装不下|放不下|过不去|嫌|不合适|不合身|不能|不舒服')
MODAL=r'(?:还是得|应该|只好|需要|还是|只能|必须|那就|要|得)'
REASON=re.compile(r'([一-鿿]{3,15}?)(?:'+SEP+r')?('+MODAL+r')([一-鿿]{2,13})('+SEP+r'.*|$)')
HEDGE=re.compile(r'可能|没|不要|先|只能|一定|务必|或是|刚才|将来|当时|除非|之前|以后|从来|已经|现在|另外|[一二三四五六七八九十两\d]')
VERB_OBJECT=re.compile('('+VERB+r')([一-鿿]{1,8})')
ACCESSORY=re.compile(r'的(?:那|这)(?:一)?[把台张条件位份本家场支卷间幅个套辆只双座瓶盒][一-鿿]{1,7}')
RELATIVE=re.compile(r'((?:借给|租给|留给|分给|属于|归还给|交给|分配给|留在|放在|摆在|来自|用在|送往|运往))([一-鿿]{2,5})')
STRICT=re.compile(r'你|他|她|我|先|也|别|不|没|都|之前|以前|曾经|今天|昨天|刚才|以后|还要|可能|应该|想|姓|电话|声音|叫|明天|已经')
DISCARD=re.compile(SEP+LEAD+r'(?:等[一会]?下|等一等|等会儿?|等等)?(?:'+SEP+r')?(?:我收回(?:这句(?:话)?|刚才的话|刚才那句)|我刚才那句不算|前面那句作废)'+SEP)


def frame(editor,text):
    if not 6<=len(text)<=94:
        return
    types,_,bounds,_=positions('revision',editor.score('revision',text))
    if not np.isfinite(bounds).all() or not np.isfinite(types).all():
        return
    at=tuple(int(k) for k in bounds.argmax(0))
    return int(types.argmax()),float(np.exp(types.max())),float(bounds.max(0).mean()),at


def pair(editor,left,old,new):
    """The roles of the displaced and final phrases must survive without the aside."""
    x=left+old+'，不对，'+new+'。'
    v=frame(editor,x)
    if not v:
        return False
    mode,confidence,boundary,(a,b,q,c,d)=v
    n=len(left)+len(old)
    return (mode>0 and confidence>=.91 and boundary>=-.19 and
            0<=a<=len(left)+2 and abs(b-n)<=1 and n<=q<=n+2 and
            n+4<=c<n+4+len(new) and d==len(x)-1)


def explanation(editor,text):
    """A reason followed by a repeated predicate cancels just the old action."""
    stops=list(REJECT.finditer(text))
    if len(stops)!=1:
        return
    mark=stops[0]
    before=text[:mark.start()]
    after=REASON.fullmatch(text[mark.end():])
    if not after or not before:
        return
    why,modal,new,tail=after.groups()
    if not WHY.search(why) or HEDGE.search(before+why+new) or re.search(
            r'我|(?:他|她)(?!方)|你|[，,。;；！! ]|别|除非|如果|不是|还是',why):
        return
    # A trailing caution about handling the same object must remain
    # verbatim. It cannot retract the orientation or start another repair.
    caution=re.fullmatch(SEP+r'(?:小心|注意)?(?:别|不要)(?:把)?[一-鿿]{0,8}(?:碰|磕|磨|蹭|弄|压|折|摔|划|刮|撞|砸)(?:坏|到|伤|花|破|碎|弯|掉)了?[。！! ]*',tail)
    if (OTHER.search(tail) and not (caution and len(OTHER.findall(tail))<=1)
            or FINAL.search(tail) or re.search(r'不|没|别|也|但|或者|先',new)):
        return
    meta=LEADING.match(before)
    if meta:
        old=before[meta.end():]
        lhs=VERB_OBJECT.fullmatch(old)
        rhs=VERB_OBJECT.fullmatch(new)
        if (lhs and rhs and lhs[1]==rhs[1] and lhs[2]!=rhs[2] and not STRICT.search(old)
                and pair(editor,'',old,new)):
            return why+'，'+modal+new+tail
    # The predicate and the subject are shared, the orientation is not.
    motion=re.fullmatch(r'([一-鿿]{1,7}?)(?:需要|打算|准备|得|要)?('+ORIENT+r')(放|挂|摆|移|贴|搬|穿|装|拿|推|写|读|走|看)',before)
    if motion and re.fullmatch(ORIENT+motion[3],new) and motion[2]+motion[3]!=new:
        subject=motion[1]
        if not STRICT.search(subject) and pair(editor,subject,motion[2]+motion[3],new):
            return why+'，'+subject+modal+new+tail


def relative(text,at):
    p,e,q,u,v=at
    if not 0<=p<e<q<u<v<=len(text):
        return
    prefix,old,common,link,last,tail=text[:p],text[p:e],text[e:q],text[q:u],text[u:v],text[v:]
    if (prefix or not ACCESSORY.fullmatch(common) or not last.endswith('的') or
            not re.fullmatch(SEP+CHANGE+SEP+'是?',link) or OTHER.search(tail)):
        return
    x=RELATIVE.fullmatch(old)
    y=RELATIVE.fullmatch(last[:-1])
    if (x and y and x[1]==y[1] and x[2]!=y[2] and not STRICT.search(x[2]+y[2]) and
            x[2] not in tail and not re.search(r'或者|以及|[的和又也]',x[2]+y[2])):
        return last+common[1:]+tail


def progression(editor,text):
    """Three positions, one repeated action and an explicit final choice."""
    stops=list(REJECT.finditer(text))
    last=FINAL.search(text)
    if not last or len(stops)!=2 or last.start() not in (stops[-1].end()-1,stops[-1].end()):
        return
    a,b=stops
    head=text[:a.start()]
    mid=text[a.end():b.start()]
    choice=re.match(r'[一-鿿]{2,10}(?=[，,。;；！! ]|$)',text[last.end():])
    verb=VERB_OBJECT.fullmatch(mid)
    if not choice or not verb:
        return
    new=choice[0]
    tail=text[last.end()+len(new):]
    v=verb[1]
    if (head.count(v)!=1 or not new.startswith(v) or
            OTHER.search(tail) or STRICT.search(head+mid+new)):
        return
    start=head.index(v)
    left,old=head[:start],head[start:]
    if (len(left)>6 or len(set([old,new,mid]))<3 or not VERB_OBJECT.fullmatch(old)
            or re.search('和|也|还|但|或|跟|再|分别|[，,。；;]',head+mid+new)):
        return
    if pair(editor,left,old,new) and pair(editor,left,mid,new):
        return left+new+tail


def withdrawal(editor,text):
    """Retain a fronted object across a clearly retracted intention."""
    m=DISCARD.search(text)
    if not m:
        return
    prior=text[:m.start()]
    after=text[m.end():]
    action=re.fullmatch(r'((?:我想|我打算|我准备|请|你|我)?把[一-鿿]{2,8}?)(卖|退|丢|扔|收|放|换|搬|送|还|剪|拆|修|洗|藏|挪)(掉|出去|起来|走|开|了)?(?:了)?[吧啊呀]?',prior)
    change=re.match(r'(?:留着|留给|放回|保留|收起来|带回|拿回|先留|存起来|还给|送给|换成|改成)[一-鿿]{0,11}',after)
    if not (action and change) or OTHER.search(after) or STRICT.search(action[1].split('把')[-1]):
        return
    obj=action[1].split('把')[-1]
    if obj in after or re.search(r'的|[你我他她]|再|先要|让|也要|还要',change[0]):
        return
    if (pair(editor,action[1],prior[len(action[1]):],change[0]) or
            pair(editor,action[1],prior[len(action[1]):],change[0].rstrip('啊吧'))):
        return action[1]+after


INSCRIPTION=re.compile(
    r'([一-鿿]{1,8}?(?:上写|上印|写上|印上|刻上|上刻|上绣|绣上|标上))([一-鿿]{2,8})'+SEP+
    LEAD+r'(?:等一下|等下|等等|不对|我说错了)'+SEP+
    r'(?:这句|这几个字|这行|前面这句|这段话)(?:不要了?|作废|不算了?)'+SEP+
    r'(?:换成|改成|换为|改为)([一-鿿]{2,8})((?:'+SEP+r'(?:后面|旁边|边上|下面|前面|最后)(?:再)?(?:画|加|添)[一-鿿]{1,8})?[。！! ]*)')
LOCAL=re.compile(
    r'我(?:刚才|刚|开始|起初|刚刚)说((?:[这那](?:个|份|套|本|张|条|段|项|幅)?)?[一-鿿]{2,9}?)'
    r'(先)?(?:别|不要)(用|印|改|动|换|打印|展示|复制|采用|保留)了?'+SEP+
    LEAD+r'(?:(?:等一下|等下|等等|不对)'+SEP+r')?我没(?:有)?(?:说|表达|讲)(?:清楚|明白)'+SEP+
    r'((?:只是|只有|仅仅是)([一-鿿]{2,7})(?:别|不要)\3'+SEP+
    r'([一-鿿]{2,9})(?:照|照常|照旧|继续|正常|仍然)\3[。！! ]*)')
CONDITIONAL=re.compile(
    r'((?:如果|要是|万一)[一-鿿]{2,8}?就(?:拿|带|穿|选|用|取|找|换))'
    r'([厚薄长短新旧大小冷热宽窄深浅高低黑白红黄绿蓝])([一-鿿]{1,4})'+SEP+
    LEAD+r'(?:应该说|我说错了是|我是说|说错了是|不对是|不对要|准确地说)'
    r'([厚薄长短新旧大小冷热宽窄深浅高低黑白红黄绿蓝])\3'
    r'((?:'+SEP+r'[一-鿿]{1,6}(?:暂时|先)?(?:别|不要)[一-鿿]{1,6})?[。！! ]*)')
CHANGE_AGAIN=re.compile(r'又|换成|换为|还要|也要|两个|不对|算了|不要了|还是|反正|暂定|作废|以后|再说|同时|记得|其他人|另[一有]|不一定|除非|问问|[你他她]|说错|想想|另外|再考虑|前面那|错了')


def inscription(editor,text):
    match=INSCRIPTION.fullmatch(text)
    if not match:
        return
    prefix,old,new,tail=match.groups()
    if (old==new or STRICT.search(prefix+old+new+tail) or CHANGE_AGAIN.search(prefix+old+new+tail)
            or HEDGE.search(prefix+old+new+tail) or old in tail):
        return
    # Verify both displaced edges and both edges of the replacement,
    # again with the aside removed. A separate literal guard runs first.
    v=frame(editor,prefix+old+'，不对，'+new+'。')
    if not v:
        return
    kind,p,bound,at=v
    n=len(prefix)+len(old)
    if (kind>0 and p>=.84 and bound>=-.06
            and at==(len(prefix),n,n,n+4,n+4+len(new))):
        return prefix+new+tail


def local_scope(editor,text):
    """Only these entire structures can license a local hold ('暂时' / '先别').

    Retain the topic, the complete condition, and the independent caution.
    Uncertainty over which version to keep must still block any output.
    """
    m=CONDITIONAL.fullmatch(text)
    if m:
        left,a,noun,b,tail=m.groups()
        if (a==b or CHANGE_AGAIN.search(left+noun+tail) or STRICT.search(noun)
                or re.search(r'或|也|和|[他她你我]|同样|试试|的话|不|没|是不是|能不能',left)
                or a+noun in tail or b+noun in tail or
                re.search(r'拿|带|穿|选|用|取|找|换|改|买',tail)):
            return
        if not pair(editor,left,a+noun,b+noun):
            return
        return left+b+noun+tail
    m=LOCAL.fullmatch(text)
    if m:
        topic,pause,op,scope,subset,rest=m.groups()
        if (subset in rest or rest in subset or CHANGE_AGAIN.search(topic+subset+rest) or
                STRICT.search(topic+subset+rest) or re.search(r'以前|另外|还|全部|和|[数分之或只又]|刚才|时间',topic+subset+rest)
                or not re.search(r'稿|文|纸|条|表|方案|图|册|设计|海报|板|书|材料|报告|通知|计划|照片|清单|文件|记录|资料|样张',topic)):
            return
        if pair(editor,topic,(pause or '')+'别'+op+'了',scope.split('，')[0].split('。')[0]):
            return topic+'，'+scope


def located(editor,text):
    if not 10<=len(text)<=94 or not (LOCAL.fullmatch(text) or CONDITIONAL.fullmatch(text)):
        return
    val=frame(editor,text)
    if val and val[0]>0 and val[1]>=.94 and val[2]>=-.17:
        out=local_scope(editor,text)
        if out and not (Counter(clean(out))-Counter(clean(text))):
            return out,dict(explicitRevision=1,learnedRepair=1,argumentVerified=1,structure='localScope')


def reconstruct(editor,text):
    if not 10<=len(text)<=94 or DOUBT.search(text) or '\n' in text:
        return
    if INSCRIPTION.fullmatch(text):
        out=inscription(editor,text)
        if out:
            return out,dict(explicitRevision=1,learnedRepair=1,argumentVerified=1,structure='inscription')
    if not REJECT.search(text) and not DISCARD.search(text):
        return
    if not (WHY.search(text) or re.search(r'太[一-鿿]{1,3}'+MODAL,text)
            or ACCESSORY.search(text) or FINAL.search(text) or DISCARD.search(text)):
        return
    val=frame(editor,text)
    if not val:
        return
    kind,prob,bound,at=val
    if bound<-.35:
        return
    for method in (relative,explanation,progression,withdrawal):
        if method==relative:
            answer=relative(text,at) if kind and prob>=.95 and bound>=-.12 else None
        else:
            answer=method(editor,text)
        if answer and 4<=len(clean(answer))<len(clean(text)) and not (Counter(clean(answer))-Counter(clean(text))):
            return answer,dict(explicitRevision=1,learnedRepair=1,argumentVerified=1,
                               structure=method.__name__)

