"""Protect verbatim requests, changed speakers and well-formed shortened nouns."""
import re
from phonetic13 import clean
from recovery17 import changed_region

EXACT=re.compile(r'只(?:能|会|会再|打算)?(?:给[您你]们?|再|读给[你您]听)?(?:念|读|报|口述)(?:一|这)(?:遍|回|次)|'
                 r'原封[不照]|原样(?:写|记|抄|留)|照着(?:原稿|我说的|前面的)念|照原(?:词|句|稿)|'
                 r'不准改|请勿[改删]|不要做(?:任何)?(?:修改|整理|润色)|每个字都要|一字都?不能(?:改|少|动)')
ACTORS=re.compile(r'(?:他们?|她们?|您们?|你们?|那[一位个人边方]+|对方|当事人|另一位|记者|师傅|老师|'
                  r'负责人|同事|朋友|亲戚)(?:刚才|上次|刚刚|一直|最先|刚|也|又|在这)?'
                  r'(?:提[起过到]?|说过?|想到|选[择中]?|指|写[下过]?|问|讲|填[过写]?|念|读|看[到见])(?:的)?(?:是|叫)')
CURRENT=re.compile(r'(?:我|咱们|你们?|他们?|她们?|这[个人边方]+)(?:这边|当时|刚才|自己|家|要|也|实际)?'
                   r'(?:说|选|提[起到过]?|讲|指|写|问|读|想|填|念|看到)(?:的)?(?:是|叫)')
RECEIVER=re.compile(r'联系方式|姓名|通讯录|发给谁|家里电话|通讯地址|联系地址|哪个人|名片上|收货人|签收人|接收人|'
                    r'邮寄地址|收件地址|台账上写|签字人|签名处|写[的上]?(?:人名|全名|本名)|名册|登记姓名')
JUDGE=re.compile(r'为准|全名|全称|完整(?:名字|名称|称呼)|一字不落|怎么拼|拼写|简称|原名|叫做|关键字|准确名称')


def different(text,prior):
    if RECEIVER.search(text):return True
    if ACTORS.search(prior) and CURRENT.search(text):return True
    for found in ACTORS.finditer(text):
        if CURRENT.search(text,found.end()):return True
    return False


def valid_short(editor,text,prior,value):
    """A fluent, shorter noun may convey exactly what the speaker intended.

    Compare the two splice-adjacent glyphs with the rest of the sentence,
    especially the longer occurrence, removed. A modifier that is a word
    by itself is not evidence that the speaker repeated that modifier.
    """
    from guardrail19 import links,local_score,prefix_evidence,suffix_evidence
    x,y=clean(text),clean(value)
    if not 2<=len(y)-len(x)<=8 or JUDGE.search(text):return False
    i,j,k=changed_region(x,y)
    if i!=j:return False
    part=y[i:k]
    pair=links(text,prior[-384:],i,j,part)
    if not pair:return False
    src,other,at,l,r,forward=pair
    if l<2 or r<1:return False
    phrase=src[at-l:at+r]
    if len(phrase)<3 or not re.fullmatch('[一-鿿]+',phrase):return False
    idx=editor.index
    left=prefix_evidence(idx,phrase,l)
    right=suffix_evidence(idx,phrase,l)
    if left<5:return False
    if r==1:
        if idx.words.get(phrase[-1],0)<7 or len(part)>3:return False
    elif right<4:return False
    if part.endswith(phrase[:l]) or part.startswith(phrase[l:]):return True
    if len(part)>4:return False
    masked=local_score(editor,phrase,l,part)
    if not masked:return False
    gain=sum(masked[2:])-sum(masked[:2])
    if r==1:return gain<2.5
    return min(masked[:2])> -6.5 and gain<5.


def check(editor,text,prior,result):
    value,stats=result
    if value==text:return result
    import literalspan19,nounedge19,farjoin19
    if farjoin19.protect(text,prior,value,editor):return text,dict(keepAnchor=1)
    if nounedge19.prevent(text,prior,value,editor):return text,dict(keepIdentity=1)
    protection=literalspan19.reason(text,prior,value)
    if protection:return text,{protection:1}
    if EXACT.search(text):return text,dict(verbatim=1)
    if different(text,prior):return text,dict(keepIdentity=1)
    import senseguard19
    ambiguity=senseguard19.reason(editor,text,prior,value)
    if ambiguity:return text,{ambiguity:1}
    if valid_short(editor,text,prior,value):return text,dict(keepShort=1)
    return result

