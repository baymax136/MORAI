"""Test terminal truncations by hiding individual characters and the entire gap.

An earlier noun must end at a clause boundary. Its next use has to start
as the subject of the following clause. A complete surface word or a new
topic vetoes the change. No generation or lookup by sentence is involved.
"""
from dataclasses import dataclass
import re
import numpy as np

import tracewords19 as link
from referenceoffer19 import output
from boundaries19 import STAKE
from audio18 import LITERAL
import reported19

PHRASE=re.compile('[一-鿿]{4,48}')
BLOCK=re.compile(
    '保留|专指|不同|故意|字面|就是要|称作|代指|谐音|同音|缩写|读音|举例|别名|别的|换话题|区分|拆开来|'
    '原来|按原|上次|上一|误写|写成|换成|顾客|照着|示范|自行|刻意|念|旧|分别|各自|单独|替代|当时|'
    '不对|不是|说错|本人|我说|对方|口令|密码|紧急|医疗|药|担保|工作证|费用|缴费|收据|过敏|实名|'
    '另一|甲方|乙方|对照|上文|下文|并非|反而|两个|两台|这边|那边|以前|后来|然后|也有|只有|另有|'
    '同名|姓|外号|简称|别动|不要|不能改|抄写|笔录|记住|指令|上面|下面|收货|计划书|编号|地址|地名|人名|'
    '谁的|叫做|原稿|口误|例句|是指|短[称名]|外号|网名|品牌|牌子|分开|简[称写]|有意|话题|强[调制]|争议|昵称')
VERBS=re.compile(
    '今天|明天|我要|小心|等会|等一下|知道|[有没有的了么他她你我这那让给得说走先再是能旁来用和帮去要过在]|'
    '安装|开通|说明了|叫作|刚才|上个月|开始|上周|之后|电话|急救|合同|金额|工资|集体|预约|价格|交易|'
    '仔细|做[个一]|报销|付款|银行|签字|买卖|账号|地点|地址|公司|自己|不能|种类|今晚|老师|主任|先生|女士')
NOUN=re.compile(
    r'(?:[机仪器剂架表册包布刀具盖箱本盒杯垫枕袋筒纸盘瓶带帽巾锅板管壶鞋灯线艇船车镜环画图球笔卡伞盘衣裤扇座碗勺表杆框袋毯片板笼柜椅桌泵锁板]|'
    r'图鉴|物品|手册|设备|装置|模式|模块|用品|工具|器材|系统|材料|软件|部件|零件|配件|资料|文件|手套|指南|家具|模型|镜头|配方|资料|合唱团)$')
# In these forms the prefix itself is a plausible label, location or material.
STANDALONE=re.compile(
    r'网|店|会|社|站|校|村|街|院|路|园|室|处|门|口|港|位|厂|地|层|台|厅|卡|人|券|包|课|队|行|馆|楼|团|班|房|'
    r'车|书|面|墙|店|室|套|鞋|球|片|票|户|章|站|盘|表|灯|画|机|器|件|钱|刀|板|纸|杯|箱|线|布|衣|笔|壳|菜|椅|桌|瓶|手|'
    r'刚|先|太|谁|半|种|每|呀|着|也|再|系|第|它|或|次|开|天|中|当|些|大|小|们|点|可|哪|到|成|家|国|边|及')
FOLLOW=re.compile(
    r'^(?:[的里]|[前后左右]侧|背后|怎么|会不会|能(?:不能|否|换|调|放|进|用|装|单|在|拿|接)|'
    r'坏了|[宽高大小长短贵重]|需要|放[在哪]|用完|有几|好用|咱们|能拆|太[大宽重窄长小]|'
    r'周[一二三四五六日]|哪[一款天个种家]|最[大小后]|还(?:能|没|可以)|可(?:以|不)|每天)')
AMBIGUOUS=re.compile(r'同时|只写|当作|使用的|测试版|亲口|聊天|之后|以前|假如|如果|看情况|有可能|不确定|猜测|或许|是不是|还要|另外|不许|不用改|不要动|不变|保密|未必|还没定|特意|有意|样例|练习|简称|不补|不用补|别补|称呼|简称|命名|叫做|旧名|商品名|昵称|叫我|音译|别改|注册|化名|缩写')


@dataclass(frozen=True)
class Clip:
    src:str
    short:str
    full:str
    target:str
    left:int
    right:int
    shift:int
    lexical:int


def locate(editor,text,history,terms):
    if (terms or not isinstance(text,str) or not isinstance(history,str) or not 5<=len(text)<=78
            or len(history)>76 or not hasattr(editor,'heads') or not hasattr(editor,'index')):
        return
    sep='。' if history and not link.STEP.match(history[-1]) else ''
    s=history+sep+text
    if not 12<=len(s)<=94 or not link.DOC.fullmatch(s):
        return
    runs=list(link.RUN.finditer(s))
    if not 2<=len(runs)<=3:
        return
    a,b=runs[0],runs[1]
    if (not PHRASE.fullmatch(a[0]) or not PHRASE.fullmatch(b[0]) or len(b[0])<5
            or b.start()<len(s)-len(text) or a.start()<len(history)<a.end()
            or not b[0][:3]in a[0]):
        return
    if len(runs)==3 and (len(runs[2][0])>12 or s[runs[1].end():runs[2].start()]not in ('，',',')):
        return
    if (any(t.search(s) for t in (STAKE,LITERAL,BLOCK,AMBIGUOUS)) or link.RevisionFilter.literal(s)
            or link.respect19.different(text,history) or link.relations19.distinction(text,history)
            or link.linkednames19.independent(text,history) or reported19.retain(s)
            or link.disconnect(text,history)):
        return
    start=a[0].find(b[0][:3])
    full=a[0][start:].removesuffix('吧').removesuffix('呢')
    n=0
    while n<min(len(full),len(b[0])) and full[n]==b[0][n]:
        n+=1
    short=full[:n]
    if (not 3<=n<=5 or not 2<=len(full)-n<=5 or s.count(short)!=2 or s.count(full)!=1
            or not NOUN.search(full) or VERBS.search(full) or STANDALONE.fullmatch(short[-1])
            or len(b[0])-n<2 or not FOLLOW.search(b[0][n:])
            or any(q in b[0][n:] for q in (full[n:n+2],short))):
        return
    vocab=editor.index.words
    if (vocab.get(short,0)>0 or vocab.get(short[-2:],0)>3 or vocab.get(short[-1]+b[0][n],0)>2):
        return
    strength=max(vocab.get(full[n-1:n+1],0),vocab.get(full[n-1:n+3],0),vocab.get(full[n-1:n+2],0))
    return Clip(s,short,full,b[0],a.start()+start,b.start(),len(s)-len(text),strength)


def verify(editor,c):
    n=len(c.short)
    missing=c.full[n:]
    base=link.words.local_score(editor,c.target,n,missing)
    if not base or not np.isfinite(base).all():
        return
    u,v,new_u,new_v=map(float,base)
    if (u> -6 or new_u< -2.5 or new_v< -2.6 or new_u-u<5 or new_v-v<-.4
            or new_u+new_v-u-v<7.6):
        return
    model=editor.semantic.load()
    t=c.full+c.target[n:]
    if len(t)>66 or any(k not in model.vocab for k in t):
        return
    # Without the source, probe each side independently, then hide the
    # entire suffix. The final test hides the last surviving letter too.
    plans=[(n,),(n+1,),range(n,len(c.full)),(n-1,n),(len(c.full)-1,)]
    batch=[]
    for ids in plans:
        probe=model.encode(t)
        for i in ids:probe[i+1]=4
        batch.append(probe)
    scores=model.predict(batch)
    logs=[]
    winners=[]
    for k,ids in enumerate(plans):
        i=ids[0]
        row=scores[k,i].astype(np.float64)
        target=model.vocab[t[i]]
        winners.append(int(row.argmax())==target)
        logs.append(float(row[target]-np.logaddexp.reduce(row)))
    a,b,whole,joint,last=logs
    if not np.isfinite(logs).all() or not winners[0] or a<-.35:
        return
    # Only allow automatic restoration when the missing unit itself,
    # its surviving neighbour and the word end are all unambiguous.
    direct=(all(winners) and min(logs)>-.8 and whole>-.18 and max(new_u,new_v)>-.35
            and min(new_u,new_v)>-1.8 and len(missing)<=3 and u< -6.5
            and ((v< -1.5 and new_v-v>1.2 and new_u+new_v-u-v>11)
                 or (c.lexical>=4 and u< -9 and v>=-.7 and new_v>=v and min(new_u,new_v)>-.5))
            and len(c.full)>=5)
    if direct or (c.lexical>=4 and b>=-2.2 and whole>=-3.8 and last>=-2.4
                  or winners[1] and winners[2] and winners[4] and min(a,b,last)>-.6 and whole>=-.4):
        return bool(direct),float(np.exp(min(0.,a)))


def check(editor,text,history,terms,*,automatic):
    c=locate(editor,text,history,terms)
    if not c:return
    proof=verify(editor,c)
    if proof is None:return
    if not automatic:
        return output(c,text,history,c.right,c.left,c.short,c.full,proof[1])
    if not proof[0]:return
    i=c.right-c.shift
    result=text[:i]+c.full+text[i+len(c.short):]
    import polish19
    if (not polish19.permit_identity(text,result) or link.relations19.veto(text,result,history)
            or polish19.competing(text,result,history)):
        return
    return link.respect19.check(editor,text,history,(result,dict(textRestored=1,textMulti=1,referenceCopy=1,
        maskedSupport=1,externalContext=int(bool(history)),textCharacters=len(c.full)-len(c.short),
        contextMethod='ending')))
