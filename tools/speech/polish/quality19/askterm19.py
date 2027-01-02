"""Optional confirmation for a shortened referent. The decoder never calls this.

The proposal and its source are exact substrings in different clauses.
The UI asks for confirmation before copying. Retain the original on dismissal.
"""
import re

from guardrail19 import opposed, DELICATE, SITE, NAMES
import refer19 as link
import textguard19 as guard
import respect19
import reported19
import relations19

FOLLOW_UP = re.compile(
    r'^(?:的|允许|有没有|会不会|可以|能|要用|用.{0,4}(?:可以|行吗)|需要|在哪|还|有[多几]|只剩|'
    r'啥时候|什么时候|多久|怎么|哪里|几[次天地个]|哪天|是否|为什么|多少钱|得[装用住]|'
    r'要[换住找还开拿放买不]|先|也[会在]|跟|这次|已经|了|坐|是[不是哪]|里|放哪|应该|麻烦你|'
    r'发[到给]|从哪里|要多久|借多久)')
NOUN = re.compile(
    r'(?:屏幕|眼镜|耳机|充电器|台灯|音箱|电池|设备|工具|天线|麦克风|零件|灯泡|课桌|座椅|'
    r'插座|收纳柜|书柜|衣柜|书架|支架|折叠椅|躺椅|显示器|遮阳伞|键盘|鼠标|背包|外壳|手环|'
    r'文件|报告|方案|路线图|清单|书单|附表|统计表|申请表|登记表|调查表|图纸|手册|目录|'
    r'课程|展览馆|场馆|礼堂|场地|基地|礼盒|讲座|专题会|交流会|运动会|营地|培训班|体验课|训练课|展览|摄影展|艺术展|'
    r'夏令营|冬令营|探索营|工作坊|工坊|图书馆|博物馆|比赛|大赛|决赛|联赛|体验馆|档案馆|'
    r'转运站|火车站|码头|售票口|入口|麦片|果汁|饮料|食品|点心|甜品|果酱|调味品|培训中心|服务点)$')
RISK = re.compile(
    r'保证|合同|用途不同|不一样|不是|不再|本地|当地|不想|都可以|哪个好|后者|原来|'
    r'旧的|款式|新式|还有一个|画的是|区分|指的是|简称|有很多|有好多|有几种|选一种|要挑|常见|'
    r'外号|不是同一|说错了|别搞混|用起来|平时|并列|名称|叫法|换个|另外|看起来|比较|审批|授权|'
    r'物流|过敏|受伤|付款|费用|金额|发票|保密|收据|确认单|账号|签名|收件|通告|签字|数字|送货|'
    r'疫情|发病|点名|填报|转账|老师说|他说|她说|你说|公司|部门|批准|负责|操作|危险|'
    r'电话|手机号码|邮箱|密码|门牌|证件|发药|急诊|不喜欢|不同款|不一样的|不考虑|不准|别加|别填|不要|'
    r'价格|百[万元]|[十零两一二三四五六七八九]万|急救|治疗|剂量|地址|人名|用药|'
    r'编号|口令|占位|变量|保留|否认|不同|不同意|识别成|错字|打错|字面意思|重新说|'
    r'[0-9A-Za-z@#%《》“”「」『』:：\r\n]')


def inspect(editor,text,history='',terms=()):
    import polish19
    import termreview19 as t
    if (not isinstance(text,str) or not isinstance(history,str) or terms or
            not 4<=len(text)<=94 or len(history)>94 or 'context' not in editor.heads.text):
        return
    raw=history+('。' if history and not t.EDGE.fullmatch(history[-1]) else '')+text
    if (not 12<=len(raw)<=94 or not t.EDGE.search(raw)
            or len(re.findall(r'[。！？!?；;]+(?=.+)',raw.rstrip('。！？!?；; ')))>1
            or any(p.search(raw) for p in (RISK,guard.NO_HUMAN,guard.NO_EDIT,guard.OPPOSED,guard.TOPIC,
                    guard.TITLE,guard.RESTRICT,guard.DISCONNECT,guard.SUGGEST_VETO,t.PLURAL,t.RECORD,t.KEEP,t.QUALIFIER,t.PERSON,t.HISTORY,
                    t.FORBID,polish19.LITERAL,polish19.CONTRAST,polish19.VERSIONS,polish19.SCOPE_BREAK,
                    polish19.DISTINCT,respect19.EXACT,NAMES,link.PAIR,link.SPEAKER,link.AGAINST,link.BLOCK))
            or reported19.retain(raw) or relations19.distinction(text,history)
            or respect19.different(text,history) or len({m['owner']for m in t.OWNED.finditer(raw)})>1):
        return
    shift=len(raw)-len(text)
    runs=list(t.CLAUSE.finditer(raw))
    if not 2<=len(runs)<=4:return
    proposals=link.proposals(raw,editor.score('context',raw),editor.index,shift)
    if not proposals:return
    hit=proposals[0]
    if hit.mode!=1 or hit.confidence<.995 or hit.boundary<-.12:return
    a,d=hit.donor
    i,j=hit.recipient
    b,c=hit.removed
    full,short=raw[a:d],raw[i:j]
    if (not (a+2<=b<c<d<i<j and i>=shift and 2<=c-b<=8 and 3<=j-i<=9 and 5<=d-a<=14)
            or a<shift<d or raw[a:b]+raw[c:d]!=short or not NOUN.search(full)
            or not t.JOIN.fullmatch(full) or not FOLLOW_UP.match(raw[j:]) or len(set(short))<3
            or raw.count(full)!=1 or raw.count(short)!=1 or t.collision(raw,raw[a:b],raw[c:d],full)
            or any(p.search(full) for p in (t.NOISE,link.RISK,SITE,guard.GRAMMAR,DELICATE))):
        return
    if any(v.score>hit.score-2.0 and (v.donor,v.removed,v.recipient)!=(hit.donor,hit.removed,hit.recipient)
           for v in proposals[1:]):return
    src=next((u for u in runs if u.start()<=a<d<=u.end()),None)
    dst=next((u for u in runs if u.start()<=i<j<=u.end()),None)
    if (not src or not dst or src is dst or opposed(src[0],dst[0]) or
            t.LOCATION.search(src[0]) and t.LOCATION.search(dst[0])):return
    prior=a<shift
    origin=history if prior else text
    reference=a if prior else a-shift
    offset=i-shift
    if text[offset:offset+len(short)]!=short or origin[reference:reference+len(full)]!=full:return
    return dict(shorter=short,longer=full,location=t.index(text,offset),donor=t.index(origin,reference),
                prior=prior,confidence=round(float(hit.confidence),5))
