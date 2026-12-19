"""Repair a strongly disfavored homophone *inside* a repeated phrase.

A cross-clause candidate must survive the paired edit head, both masks in
both reading orders, each sentence by itself, and a noun-only test. Earlier
mentions are read-only. This pass cannot insert, delete or reorder anything.
"""
from collections import defaultdict
import re

import guardrail19 as guards
import lexical19
import refer19
import respect19
import relations19
import carry19
import distance19

BREAK=re.compile('(?<![一-鿿])[一-鿿]{3,68}(?![一-鿿])')
VETO=re.compile(r'地址|学校|学院|大学|中学|小学|景区|店铺|品牌|招牌|路牌|地图|单位名|专名|说法|笔画|同音|相近|'
                r'楼盘|邮寄|路口|商店|大厦|大楼|车站|叫|地铁站|笔名|原字|逐字|写成|不要|别改|保留|区分|两位|'
                r'商号|网名|书名|歌名|发言|讲的是|说的是|写的是|两个|两款|两个字|一款|另一|登记|报错|'
                r'缩写|只写|刻意|错字|读错|注音|发音|怎么念|姓名|拼写|抄录|游戏名|商标|型号|原样|密码|说明书|'
                r'和前面|上一个|下面的|以外|分别|歌手|主演|演员|人家|诊所|院长|处长|教练|秘书|老师|同学|同事|'
                r'车牌|地名|街道|村里|路上|东门|西门|小区|名叫|那个字|并列|那个是|这个是|另一家|哪个是|这次用|'
                r'两边|对面|同时|比对|第二个|第二款|应当|第一款|不同|省道|处方|患者|缩略|门诊|医学|剂量|片剂|'
                r'录音原文|原封|不是同|姓名表|无关|照着|强制|支付|采购|下单|付款|借款|签字|签署|公章|票据|[\n\r\t“”【】《》「」:：\[\]@#%$￥&A-Za-z0-9]')
LOCAL=re.compile(r'电话|师傅|收件|客户|收货|联系人|朋友|一个人|拨给|告诉|全称|家里人|叫|签收|联系电话|故乡|老家|出生|村口')
ADDRESS=re.compile(r'(?:路|街|里|道|巷|城|庄|村|县|市|区|镇|楼|山|岛|河|宫|湾|湖|苑|馆|园|庭|坊|桥|府|座|'
                   r'阁|港|院|台|店|场|厂|站|号|堂|牌|省|先生|女士|学|弟|姐|哥|坦|师|说|家|户|的|吧|呢|吗)$')
GRAMMAR=set('了的是着在和与应有给还跟要刚到都过得地为那个这还才也来去很几再但或又及按先把说做能想让各将被只上下左右大小中前后开关新旧高低多少发收今明年时分日月号点')
UNCHANGED=('keepRecord','keepSpoken','keepContrast','keepTerm','verbatim','keepShort','keepScope',
           'keepIdentity','keepProperName','keepRevisionPause','keepLexical','keepCritical','keepEntity')


def phrases(index,prior,text):
    """Join on identical left/right neighbors and the disputed syllable."""
    groups=defaultdict(list)
    for current,body in enumerate((prior,text)):
        for part in BREAK.finditer(body):
            s=part[0]
            for i in range(1,len(s)-1):
                if s[i] in GRAMMAR:continue
                if s[i-1] in GRAMMAR and s[i+1] in GRAMMAR:continue
                groups[s[i-1],s[i+1]].append((s,i,current,part.start()))
    for group in groups.values():
        if len(group)!=2:continue
        (x,a,way,pos),(y,b,now,end)=group
        if not now or (way==now and pos==end) or x[a]==y[b]:continue
        if index.distance(x[a],y[b])!=0:continue
        l=h=1
        while min(a,b)>l and x[a-l-1]==y[b-l-1]:l+=1
        while a+h+1<len(x) and b+h+1<len(y) and x[a+h+1]==y[b+h+1]:h+=1
        yield x,y,a,b,l,h,end+b,not way


def reliable(editor,x,y,a,b,l,h):
    u=x[a-l:a+1+h]
    v=y[b-l:b+1+h]
    if not 3<=len(u)<=13 or len(x)+len(y)>91:return
    if (guards.DELICATE.search(u+v) or ADDRESS.search(u) or guards.SITE.search(u) or
            re.search(r'(?:姓|小|老|阿|看见|找到|联系|念|外号|指|听成|到|住在|名为|是名|见过)$',x[:a-l]) or
            len(set(u)-refer19.COMMON)<2 or editor.index.read(u)!=editor.index.read(v)):return
    if lexical19.frequency(editor,y,b) or editor.index.words.get(v,0)>0:return
    if len(u)==3 and editor.index.protected(v,l):return
    if relations19.OPPOSITION.search(x+y) or guards.opposed(x,y):return
    joint=x+'。'+y
    options=refer19.proposals(joint,editor.score('context',joint),editor.index)
    if not options:return
    top=options[0]
    ranges={(a-l,a+h+1),(len(x)+1+b-l,len(x)+2+b+h)}
    if (top.mode!=2 or top.confidence<.998 or top.boundary<-.31 or
            {tuple(top.donor),tuple(top.recipient)}!=ranges):return
    # The reference model can reverse its preferred donor. Never rewrite
    # history to satisfy the direction. Independently test both instances.
    for row,spots,minimum in ((joint,[a,len(x)+1+b],6.5),(y+'。'+x,[b,len(y)+1+a],6.5),
                              (u,[l],6.),(x,[a],3.6),(y,[b],3.6)):
        v0=guards.read_pair(editor,row,spots,x[a]*len(spots),y[b]*len(spots))
        if v0 is None or min(v0)<minimum:return
    return top


def review(editor,text,prior,result):
    value,trace=result
    if value!=text or not 5<=len(text)<=480 or 'context'not in editor.heads.text:return result
    if any(trace.get(s)for s in UNCHANGED)or any(v and 'fallback'in k.lower()for k,v in trace.items()):return result
    import polish19
    if len(prior)>distance19.HISTORY:return result
    both=(prior+'。' if prior else '')+text
    if (VETO.search(both) or carry19.HARD.search(both)or respect19.EXACT.search(both)
            or polish19.SCOPE_BREAK.search(both) or polish19.LITERAL.search(both) or polish19.multiple(text,prior)
            or relations19.distinction(both) or distance19.COMPETING.search(both) or refer19.BLOCK.search(carry19.waiting(both))
            or relations19.LABEL.search(both) or respect19.different(text,prior)
            or any(f.search(both) for f in (refer19.LITERAL,refer19.SPEAKER,lexical19.DANGER))):
        return result
    candidates=list(phrases(editor.index,prior,text))
    if len(candidates)!=1:return result
    x,y,a,b,l,h,idx,outside=candidates[0]
    if not outside and prior:return result
    both_local=x+'。'+y
    if any(p.search(both_local) for p in (LOCAL,guards.SITE,guards.NAMES,guards.NEUTRAL,refer19.BLOCK)):return result
    original=y[b-l:b+h+1]
    proposed=x[a-l:a+h+1]
    if both.count(original)!=1 or both.count(proposed)!=1:return result
    if re.match('[路街巷镇号院厂牌站庄县市校苑村]',x[a+h+1:])or re.match('[路街巷镇号院厂牌站庄县市校苑村]',y[b+h+1:]):return result
    new=text[:idx]+x[a]+text[idx+1:]
    if editor.keep_entity(text,new) or polish19.competing(text,new,prior):return result
    check=reliable(editor,x,y,a,b,l,h)
    if not check:return result
    return new,dict(externalContext=int(outside),contextSpelling=1,insideCompound=1,maskedSupport=1,
                    referenceConfidence=round(float(check.confidence),6),semanticEdits=1)


