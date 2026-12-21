"""A read-only expansion for a broken label in a follow-up question.

Eligible labels are copied in full from an adjacent clause. Querying this
module cannot change either the transcript or stored conversation context.
One unresolved rival, role change or request to copy literally is a veto.
"""
import re
import numpy as np

import tracewords19 as context
from refer19 import proposals
from termreview19 import index

BARRIER=re.compile(
    '旧|上次|上回|碰到|原来|其他|司机|一般|顾客|特意|要挑|颜色|多少种|便宜|有好多|款式|选择|去年|换一个|邻居|东西|'
    '近来|去的是|今年|明年|收门票|也在|好像|与此同时|有几种|外地|客人|可能|方便|同时|前[面边]|后[面边]|[上下左右]边|'
    '这边|那边|这份|那份|顺序|分别|第[一二三]|有的|也有|也要|又要|要的是|两[份件张把台套]|一边|不同|两种|'
    '保险|[领办]证|授权|缴费|定金|账单|到账|押金|消费|退款|赔偿|支付|买卖|下单|转交|寄送|船票|火车票|'
    '委托|借条|合同|罚款|证明|身份证|处方|医院|检查单|安全|决定|临时|不是说|只是|算了|登记人|'
    '照片上|这一[次行]|原先|据说|请保留|[问答]句|刻意|怎么写|写着|还叫|牌[子号]|俗称|照[旧原]|念|小名|'
    '单独|其他人|别家|材质|单买|另[买找]|一并|型号|种类|哪个|哪种|哪家|隔壁|对比|普通|常用|还是|以前|也可以')
PREDICATE=re.compile(
    '谁|哪|一|[两三四五六七八九十的我你他她了有都也跟着让是给和头个多摆需叫下旁对才]|在(?!线)|'
    '不是|得要|听到|等[候待]|搞|说|放进|带上|正在|可以|怎么|很快|起来|好像|快要|便宜|后面|前面|'
    '到[了手]|最好|开始|应该|必须|还有|以后|之前|之后|外面|里面|正在|大概|已经|可能|于|'
    '办理|城[东南西北]|[东南西北]门|叫做|拿到|别的|就要|前往|其实|已经|试试|合同|保险|号码|公章')
PLACE=re.compile(
    '(?:学校|中心|大楼|大厦|商场|公司|车站|医院|书店|酒店|名字|宿舍|协会|办公室|商店|社区|队员|集团|'
    '服务站|快递点|地址|交叉口|站点|大学|入口|出口|分部|场所|上课|出行|'
    '[乡村馆园楼所室校站店区厅道街门车院队班社篇厂营号房片屋楼证市省县镇局路校部处厂港岛桥巷山江湖])$')
CATEGORY=re.compile(
    '^(?:户外|高档|电动|手工|自动|进口|出口|原木|通用|折叠|家用|大型|迷你|小型|手动|便携|普通|国际|全新|'
    '专业|塑料|中式|各种|无线耳|台式|各类|简易|木制|冷冻|标准|常用|传统|公开|内部|通用|一次性|'
    '便宜|现有|新款|特殊|全体|[红绿蓝灰银白黑金黄紫粉橙棕]色)')
GENERIC=re.compile('室[内外]机|[商工民]业机|[主公]机|全国赛|手工艺|学生证|移动设备|蓝牙耳机|无线设备')
EDGE=re.compile('^[呢了谁有去和是到我这他她给吗不对的多少]|谁$|[到有呢吗的这去和在我谁了吗]$')
LEAD=re.compile(r'(?:[这那](?:个|台|种|本|张|套|份|款)?|我(?:在|要)?(?:找|用|拿)(?:那个|这个))?')


def possible(c,text,history):
    if (not c or BARRIER.search(c.seq) or context.fixed_context(c,text,history)
            or context.disconnect(text,history) or context.masked.NO_EDIT.search(c.seq)
            or context.masked.DISCONNECT.search(c.seq) or context.masked.SUGGEST_VETO.search(c.seq)):
        return False
    # Check the two flanks before invoking the context model.
    return (len(set(c.source).intersection(c.target))>=3 and any(
        c.source[i:i+2] in c.target for i in range(len(c.source)-1)))


def output(c,text,history,i,a,short,longer,confidence):
    loc=i-c.shift
    if loc<0 or text[loc:loc+len(short)]!=short:
        return
    prior=a<c.shift
    source,pos=(history,a)if prior else (text,a-c.shift)
    if source[pos:pos+len(longer)]!=longer:
        return
    return dict(shorter=short,longer=longer,location=index(text,loc),prior=prior,
                donor=index(source,pos),confidence=round(float(confidence),5))


def choose(editor,c,text,history):
    # Existing forward proposals are checked first. Here the complete
    # mention has to start later in the same uncommitted text.
    if history or not any(c.target[i:i+2]in c.source for i in range(len(c.target)-4)):
        return
    hits={}
    for q in proposals(c.seq,editor.score('context',c.seq),editor.index,c.shift):
        a,b=q.donor
        i,j=q.recipient
        u,v=q.removed
        if (q.mode!=1 or not 2<=v-u<=8 or not 3<=j-i<=7 or not 5<=b-a<=13
                or q.boundary<-.70 or q.confidence<.95 or not a+2<=u<v<b):
            continue
        if c.b<=a<b<=c.b+len(c.target) and c.a<=i<j<=c.a+len(c.source):
            segment,offset=c.source,c.a
        else:
            continue
        short,longer=c.seq[i:j],c.seq[a:b]
        if (c.seq.count(short)!=1 or c.seq.count(longer)!=1 or len(set(short))<3
                or not LEAD.fullmatch(segment[:i-offset]) or j>=offset+len(segment)-1
                or any(k.search(longer) for k in (PREDICATE,PLACE,context.DANGER,context.ROLE))
                or any(k.search(short) for k in (GENERIC,CATEGORY,PLACE,EDGE))
                or editor.index.words.get(short,0) or editor.index.words.get(short[u-a-1:u-a+1],0)):
            continue
        result=c.seq[:i]+longer+c.seq[j:]
        hits.setdefault(result,(q,short,longer,segment,offset))
    if len(hits)!=1:
        return
    q,short,longer,segment,base=next(iter(hits.values()))
    a,b=q.donor
    i,j=q.recipient
    l,r=q.removed
    scores=context.words.local_score(editor,segment,i-base+l-a,c.seq[l:r])
    if not scores or not np.isfinite(scores).all():
        return
    before,after,new_left,new_right=scores
    dl,dr=new_left-before,new_right-after
    # Check both boundary characters with the donor removed. The larger
    # language context alone would reward repetition even across objects.
    gain=dl+dr
    if not (min(dl,dr)>=-.4 and gain>=6.8 and min(new_left,new_right)>=-4.3):
        return
    return output(c,text,history,i,a,short,longer,q.confidence)


def hint(editor,text,history,terms):
    c=context.read(text,history,terms)
    if (terms or not possible(c,text,history)
            or not hasattr(editor,'heads') or 'context' not in editor.heads.text):
        return
    return choose(editor,c,text,history)
