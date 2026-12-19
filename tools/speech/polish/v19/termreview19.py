"""Confirmation-only phrase expansion. Never part of editor.analyze().

The visible short form must be a literal subsequence broken once. The
source must exist once in another clause, with a single recoverable gap.
Use the exact offsets chosen by the model, and return no revised text.
No fuzzy names, abbreviations requested by a user, competing references,
new spellings or ungrounded phrases. Index strings as UTF-16 for the UI.
"""
import re
from collections import defaultdict
import refer19 as link
import guardrail19 as guard
import respect19,reported19,relations19
from turnrules19 import FORBID,HISTORY
from polish19 import LITERAL,CONTRAST,DISTINCT,VERSIONS,term_change,SCOPE_BREAK

KEEP=re.compile(
    r'不[要用可许准必能].{0,5}(?:补|扩|填|改|润|动|修|加|替换)|(?:原本|省略|本来|另有|只需|就叫|只叫|写成|另一个|故意|留着|分别|同时|对面|另一|另外|隔壁|别的|'
    r'旧款|新款|简略|缩略|原话|原意|逐字|全名|旧名|原称|另称|简称|简称为|照旧|原样|不同|两件|两份|两台|两个|冒充|同名|同音|短名|分开|并列|'
    r'短一点|短一些|全称|别称|称作|就写|我姓|只说|缩短|短称|简写|短的|原词|不要|别动|别改|保留|替换|而非|其实是|不是指|说错|说反|改口|换成|算了|'
    r'不是那|取代|不要弄|他家|左右两|不同的|你家|隔壁|旁边还|一边|跟之前|又要|并不是|以外|除了|比较一下|上一个|短信|口令|签字|医疗|钥匙|燃气|安全|'
    r'油烟|报警|收款|保险|发票|转交|申请单|急救|药物|车牌|价格|支付|打款|收费|快递|凭证|下单|账单|身份证|剂量|处方|交易|打印|收件人|抄送|寄送|'
    r'密码|编号|操作指令|投资|代码|证件|地址|网址|代号|授权|停机|更改|外号|客户|内容一致|别名|也叫|不一样|同时)|[<>{}=`\\#%$@&]')
EDGE=re.compile('[，,。；;！？!?、\n]')
JOIN=re.compile(r'[一-鿿]+')
QUALIFIER=re.compile(r'颜色|材质|白色|普通|常规|还要|前后|哪一个|是另|都要|熟悉|牌子|厂家|商标|别家|新开|新装|同时|也在|也有|另一家|还有一|另买|两家|各有|各自')
PERSON=re.compile(r'(?:老板|主任|老总|演员|同学|女士|先生|小姐|师傅|老爷爷|经理|朋友|老师|护士|警官|上校|医生|负责人|人名|姓名|外号|教授|姓氏|编号|亲戚)')
CLAUSE=re.compile(r'[^，,。；;！？!?、\n]+')
NOISE=re.compile(r'时候|今天|就是|真的|怎么|知道|觉得|以为|可以|那里|这样|东西|那个|还有|上面|为什么|其实|我们|应该|现在|这个|他们|哪个|比较|已经|因为|所以|然后|可能|'
                 r'是|都|又|这里|记得|当然|没有|的话|然后|呢|的|进行|认为|刚才|不好|出来|一下|大家|这样子|东西|提供|有没有|那么|地方|他家|说过|考虑|一下子|使用|反正|起码|一下')



PLURAL=re.compile(r'河[东西南北]|[左右][边侧手]|路[东西南北]|哪边|那边|东区|西区|另一|倒是|但是|只是|然而|结果却|我去的是|我的是|[我他她]买的|我爸|我妈|你爸|你妈|除了|反过来|反而|改成|改了|还没到|没到货|没来|没拿|两样|订了|先送|和我|租的|所说的|却|另外|品种|型号|二者|改作|只是叫|这一家|发群|搬走|要搬|没有到|相反|分开来|标牌|工作牌|[一两二三四五六七八九十0-9]+[盒瓶支块根个片套袋件台双副份名位条把本张辆桶]|'
                  r'中心|市场|广场|书店|商场|大楼|火车站|车站|酒店|机场|阿姨|小[王张李赵刘林许周吴苏黄郑孙]|送[到给来]|哥哥|妹妹|姐姐|弟弟|他的|她的|他们的|你们的|不是同|不同意|各要|一张|那一份|再给|再买|另购')
LOCATION=re.compile(r'在|搬|靠近|放[到在]|到了|靠着|位于|通往|属于|去[过了]|就在|[在到]那')
OWNED=re.compile(r'(?P<owner>你|她|他|我|咱|您|父亲|母亲|爸爸|妈妈|哥哥|姐姐|弟弟|妹妹|朋友|老师|丈夫|同事|家人)(?:们)?(?:想|要|准备|买|用|拿|在|去|把|有|找|已经|喜欢|需要|打算|选|的|说|带|吃|刚|来)')
RECORD=re.compile(r'原文|开头|最后这两个字|原[名称]|原来的|原来那个|照着|照录|标点|不许|原封|我再说|转述|照抄|原样|别人说|改写|这句话|错别字|缩写|说法|署名|别把|不想把|再说一遍|字样|可能不是|另外一|旧的|新的那|新的和|作废|回头再|不一样')

def index(text,i):
    return len(text[:i].encode('utf-16-le'))//2


def collision(text,prefix,suffix,full):
    """Another surface form using the same two anchors invalidates the choice."""
    for m in re.finditer(r'(?='+re.escape(prefix)+')',text):
        p=m.start()
        for n in range(1,11):
            j=p+len(prefix)+n
            if text.startswith(suffix,j) and JOIN.fullmatch(text[p:j]):
                if text[p:j+len(suffix)]!=full:return True
    return False


def inspect(editor,text,history='',terms=()):
    if (not isinstance(text,str) or not isinstance(history,str) or
            not 4<=len(text)<=256 or len(history)>384 or
            'context'not in editor.heads.text):return
    if '\r'in history+text:return
    separator='。'if history and not EDGE.fullmatch(history[-1])else ''
    raw=(history+separator+text).replace('\n','。')
    if not EDGE.search(raw) or len(raw)<13:return
    if (any(p.search(raw)for p in (KEEP,PLURAL,RECORD,QUALIFIER,PERSON,LITERAL,HISTORY,SCOPE_BREAK,
            CONTRAST,VERSIONS,DISTINCT,FORBID,link.BLOCK,link.PAIR,link.SPEAKER,
            link.AGAINST,guard.NAMES,respect19.EXACT)) or reported19.retain(raw)
            or relations19.distinction(text,history) or respect19.different(text,history)):return
    if len({m['owner']for m in OWNED.finditer(raw)})>1:return
    # A cheap test precedes the context model even on a full page.
    shift=len(raw)-len(text)
    runs=list(CLAUSE.finditer(raw))
    if len(runs)<2 or len(runs)>32:return
    pairs=defaultdict(list)
    for n,m in enumerate(runs):
        for u in JOIN.finditer(m[0]):
            w=u[0]
            for i in range(len(w)-1):pairs[w[i:i+2]].append(n)
    if not any(len(set(v))>=2 for v in pairs.values()):return
    candidates={}
    work=[]
    if len(raw)<=94:work.append((0,raw,shift))
    else:
        for n,right in enumerate(runs):
            if right.end()<=shift:continue
            for left in runs[max(0,n-2):n]:
                a,b=left.start(),right.end()
                if not 11<=b-a<=94:continue
                common={raw[i:i+2]for i in range(a,left.end()-1)}&{raw[i:i+2]for i in range(right.start(),b-1)}
                if len(common)<2:continue
                work.append((a,raw[a:b],max(0,shift-a)))
                if len(work)>4:return
    for start,x,minimum in work:
        model=x.replace('\n','。')
        options=link.proposals(model,editor.score('context',model),editor.index,minimum)
        if not options:continue
        hit=options[0]
        if hit.mode!=1 or hit.confidence<.995 or hit.boundary<-.15:continue
        a,d=hit.donor
        b,c=hit.removed
        i,j=hit.recipient
        full,word,short=x[a:d],x[b:c],x[i:j]
        if not (min(b-a,d-c)>=2 and 2<=c-b<=8 and 6<=len(full)<=14
                and len(short)>=4 and x[a:b]+x[c:d]==short and i>=minimum):continue
        if (not JOIN.fullmatch(full) or NOISE.search(full) or link.RISK.search(full)
            or guard.DELICATE.search(re.sub('无线|无人机','',full))
            or len(set(short))<3 or raw.count(full)!=1 or raw.count(short)!=1):continue
        if collision(raw,x[a:b],x[c:d],full):continue
        if any(y.score>hit.score-2.0 and
               (y.donor!=hit.donor or y.recipient!=hit.recipient or y.removed!=hit.removed)
               for y in options[1:]):continue
        src=next((m for m in runs if m.start()<=start+a and m.end()>=start+d),None)
        dst=next((m for m in runs if m.start()<=start+i and m.end()>=start+j),None)
        if not src or not dst or src is dst or guard.opposed(src[0],dst[0]):continue
        if LOCATION.search(src[0]) and LOCATION.search(dst[0]):continue
        if guard.SITE.search(full):continue
        origin=start+a
        last=start+d
        if origin<shift<last:continue
        k=start+i-shift
        proposal=text[:k]+full+text[k+len(short):]
        if (text[k:k+len(short)]!=short or term_change(text,proposal,terms) or
            any(v and (v in full or v in short) for v in terms or ())):continue
        prior=origin<shift
        source=history if prior else text
        offset=origin if prior else origin-shift
        if source[offset:offset+len(full)]!=full:continue
        candidates[k,full]=dict(shorter=short,longer=full,location=index(text,k),
             donor=index(source,offset),prior=prior,confidence=round(float(hit.confidence),5))
    if len(candidates)==1:return next(iter(candidates.values()))
