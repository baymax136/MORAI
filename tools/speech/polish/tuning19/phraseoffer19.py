"""A source-linked, reversible reference for a compound across a sentence break.

Both surviving parts must be found in the previous expression. A fluent
abbreviation can be intentional, even when the longer expression has much
better probability. Never place this proposal in the automatic output.
"""
import re

import numpy as np

import tracewords19 as links
import referenceoffer19 as reference
from refer19 import proposals
from boundaries19 import STAKE
from audio18 import LITERAL
from termreview19 import collision

# Exclude labels that can refer to different items, people or legal records.
LABEL=re.compile(r'名称|品类|品牌|设备名|厂商|厂牌|标牌|挂牌|俗称|外号|通常|全称|商标|译名|产品名|常用|统称|署名|字迹|'
                 r'地名|景区名|校名|旧版|新版|款式|颜色|型号|收门票|收费|门票|司机|书名|小名|代表处|材料名|原料|'
                 r'合同|凭证|收据|货款|承诺|证件|申请|临时|证书|证明|许可|命令|提交|核实|信息表|号码|身份证|门禁|'
                 r'简称|短名|简称为|简称叫|不要|别改|别补|不要补|顺序|条件|各有|分别|比较|对比|写的是|写了|叫作|'
                 r'价位|多少钱|售价|有没有更|类似|种类|还有一|单买|别家|附近|左边|右边|他家|她家|同事|他们的|'
                 r'以前|上回|不是|其实|我[还也]要|换成|另一|另买|都是|全是|第[一二三四五]|同一个|不同|旧文件|他买|轮流')
DESC=re.compile(r'^(?:[红蓝绿白黑灰紫黄棕橙银金粉]色|家用|通用|桌面|国内|国际|外国|全国|名牌|普通|传统|本地|标准|通用|户外|'
                r'手工|小型|大型|高档|自动|手动|电动|自制|木制|塑料|无线|冷藏|进口|国产|折叠|迷你|中式|专业|简易|各种|多用|'
                r'儿童|学生|老年|青年|少儿|成人|公开|内部|大号|小号|特殊|一次性|常用|室内|室外|男女|男士|女士|特价|常规)')
JOINER=re.compile(r'(?:叫|拿|扔|会(?!$)|有|过|没|好|我|你|他|她|谁|[左右]边|旁[边的]|和|与|及|就|到|该|'
                  r'[是了的在给从把为都再这那要先去来才让呢个种款也说了请想旧]|能(?!源|耗|效)|不(?!锈钢)|今天|昨天|明天|平常|一直|'
                  r'知道|刚才|才是|这样|里面|东西|曾经|还有|系统里|临时|买|使用|一个|可能|装[了上着]|后面|'
                  r'[一二三四五六七八九十百千万亿零两])')
ENDING=re.compile(r'(?:[膜罩帘杆镜盖架板卡座柜图壶册仪线屏轮盒伞刀灯扇键点机罩器壳]|平台|套装|工具|模块|部件|系统|程序|展览会|见面会|交流会)$')
NATURAL=re.compile(r'书架|图册|电灯|屏幕|台灯|空调机|手机|电器|电风扇|照明灯|显示器|处理器|工具箱|装饰灯|耳机|电视机|电源线|'
                   r'电子设备|遥控器|无线设备|说明书|电池|电脑|相机|耳麦|调味料|工具书|软件系统|设备|洗衣机|[电座手球茶]壶')
AFTER=re.compile('^(?:可以选|差不多|类型|和|与|太贵|比|有好多|介绍|分为|有几款|有几个|有很多|哪个好|谁家|别人|也是|也有|也能|另外|太便宜|指的是|会不会是|都|更|这种|一般|什么样|有多少|有别的|与其|叫|叫什么|还有吗|里面有几|还有一|有一个|是指|一种|便宜|是哪个|多少钱|怎么样|好不好|该怎么选|怎么挑)')


def hint(editor,text,history,terms):
    c=links.read(text,history,terms)
    if not c or len(c.source)<7 or len(c.target)<6 or c.target[:2] not in c.source:
        return
    # Only adjacent complete phrases in a single turn or an explicit
    # reference. Do not cross an intervening speaker or another topic.
    if (c.a or c.source.count(c.target[:2])!=1 or c.seq.count(c.target[:2])!=2
            or not 12<=len(c.seq)<=80 or (c.target[:3] in c.source
            and not any(c.source.endswith(c.target[k:k+1]) for k in range(3,min(6,len(c.target)))))
            or not re.fullmatch(r'[，,。！？!?\n]{1,2}',c.seq[c.a+len(c.source):c.b])
            or not getattr(editor,'heads',None) or 'context' not in editor.heads.text
            or DESC.search(c.target) or LABEL.search(c.seq) or STAKE.search(c.seq)
            or LITERAL.search(c.seq) or links.fixed_context(c,text,history)
            or links.masked.SUGGEST_VETO.search(c.seq) or links.masked.NO_EDIT.search(c.seq)
            or links.masked.DISCONNECT.search(c.seq) or links.masked.TITLE.search(c.seq)):
        return
    start=c.source.index(c.target[:2])
    complete=c.source[start:]
    if not 6<=len(complete)<=13 or not ENDING.search(complete) or JOINER.search(complete):
        return
    if re.search('新开|多个|左|右|两[台个张款套家种只]|门口|牌子|上印|称为|单独|举例|单买',c.source[:start]):
        return
    hits={}
    for q in proposals(c.seq,editor.score('context',c.seq),editor.index,c.shift):
        a,b=q.donor
        i,j=q.recipient
        l,r=q.removed
        if (q.mode!=1 or q.boundary<-.3 or q.confidence<.992 or a!=start
                or b!=len(c.source) or i!=c.b or not 3<=j-i<=6 or not 3<=r-l<=8
                or not 2<=l-a<=5 or not 1<=b-r<=2):
            continue
        short=c.seq[i:j]
        first=short[:l-a]
        last=short[l-a:]
        tail=c.target[len(short):]
        if (first+c.seq[l:r]+last!=complete
                or len(tail)<3 or AFTER.search(tail) or len(set(short))!=len(short)
                or len(first)<2 or NATURAL.search(short) or c.seq.count(short)!=1
                or editor.index.words.get(short) or editor.index.words.get(short[l-a-1:l-a+1])
                or collision(c.seq,first,last,complete)
                or links.linkednames19.possible_name(short) or links.linkednames19.possible_name(complete)):
            continue
        hits[(a,b,i,j,l,r)]=q
    if len(hits)!=1:
        return
    (a,b,i,j,l,r),q=next(iter(hits.items()))
    # Score the two *surviving* characters in the recipient alone.
    scores=links.words.local_score(editor,c.target,l-a,c.seq[l:r])
    if not scores or not np.isfinite(scores).all():
        return
    before,after,first,last=scores
    gain1,gain2=first-before,last-after
    if min(first,last)<-5.4 or min(gain1,gain2)<.8 or gain1+gain2<6.2 or min(before,after)>-4.5:
        return
    return reference.output(c,text,history,i,a,c.seq[i:j],complete,q.confidence)
