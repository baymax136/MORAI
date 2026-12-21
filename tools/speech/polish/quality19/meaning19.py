"""Bound context edits to spans with independent lexical evidence.

Reject expansions at a valid boundary even when the long name is nearby.
For a new spelling, look up an unambiguous donor and mask the disputed
letter in each clause in isolation. No previous text is modified or stored.
"""
import re

import guardrail19 as g
import lexical19
import literalspan19 as literal
import refer19
import relations19
import respect19
import textguard19 as gate
from phonetic13 import clean
from recovery17 import changed_region

# Keep two subjects separate even when neither speaker is a stored
# contact. The runtime vocabulary does not enumerate every surname.
PERSON_FORM = (r'(?:' + literal.NAME + r'|[小老阿]?[黎谭覃邓彭贺卢兰雷汤韦万付莫赖戴龙段邵史邹贾邱曾夏孟白江易孔杜向廖毛邢盛房袁廖文岳欧尹常潘熊崔龚范侯祝翟叶许陆][一-鿿]{1,2})')
PERSON_START = re.compile(
    r'(?:^|[，。；、！？,;!?\s]|请|给|去找|叫|由|和|交给|发给|通知|转告|问|转给|找|联系|接|是|让|说|告诉)'
    r'(?P<who>' + PERSON_FORM + r')(?=(?:的|家|跟|与|和|也|都|没|去|来|在|要|给|请|已经|刚|还|先|'
    r'才|那边|今天|昨天|明天|现在|正在|上午|晚上|下午|早上|周[一二三四五六日天]|星期|月底|下周|这周|'
    r'刚刚|负责|签|到|做|会|说|提|来|排|住|带|等|走|想|打|回|发|写|报|选|做|收|留|拿|问|'
    r'坐|搭|骑|开车|自驾|开会|出门|散步|买|请假|送|处理|代班|确认|放假|接手|值班|加班|出差|进|乘|收拾|看|上班|下班|陪|吃|喝|乘坐|休息|休假|完成|管理|准时|继续|有事|不来|出发|参加|出席|同意|回复|不同意|报名|提前|迟到|排队|'
    r'同事|先生|女士|老师|师傅|负责人|领导|经理|主任|司机|同学|小姐|总监|秘书|本人|[，。；！？,;!?\s]|$))')
LABEL = re.compile(
    r'代号|专名|原称|名称|全名|字眼|叫法|说法|简称|短称|单位名称|几个字|写法|拼法|同音|读作|'
    r'标牌|招牌|抬头|名牌|地名|字面|歌词|外号|人名|表述|住址|学校名|写的字|那个词|文件名|'
    r'不要动|不要改|按原|引用|原文|保留|照录|录下来|说错|口误|重说|不同|区别|相反|分别|叫做')
PART = re.compile(r'[一-鿿]{2,}')
BREAK = re.compile(r'[。；？！?!;\n]')
STOP = re.compile(r'不是|之外|以外|不用|禁止|相邻|原样|叫|另|同名|同事|姓|班长|校长|领导|的名字|朋友|'
                  r'地址|账号|别名|语音|音译|原话|条件|如果|前面|后面|书面|开关|说明书上写|商标|标注|'
                  r'颜色|客户|两种|要求|部门|员工|银行|证件|补齐|改为|转发|收件|对方|原来|[了吧的呢]字')
CONTENT = re.compile(r'[零〇一两二三四五六七八九十百千万亿\d①-⑳A-Za-z#@%/《》“”「」『』:：]')
# A terminal character of a tight compound is usually a poor head on
# its own. Require a high-frequency join in the donor as well.
DEPENDENT = re.compile(
    r'(?:系统|设置|装置|设施|电话|数据|按钮|报告|公告|开关|设备|配置|记录|纪录|视频|资格|原料|'
    r'中心|规则|条例|办法|要求|信息|标准|证明|图纸|调度|采购|过程|入口|管理|编号|编码|准则|'
    r'车辆|用户|资源|建设|规范|意见|设计|升降|仪器|章程|政策|考试|声明|课程|流程|地址|细则)$')
PRONOUN = re.compile(r'我|你|她|他|它|可能|这个|就是|啊|不|没|在|的|了|要|就|那|呢|与|还|给|来|去|都|很|会|一个|是|到|说|为|从')
NUMBER_ROOT = re.compile(r'[零〇一两二三四五六七八九十百千万亿0-9]')
PRESERVE = ('keepTerm','keepRecord','keepSpoken','keepProperName','keepLabel','keepScope','keepPriorScope',
            'keepIdentity','keepContrast','keepCritical','verbatim','keepRelation','keepCompeting',
            'keepHistory','keepSense','keepLexical','reportedSpeech','disputedIntent','protected')


def personal(surface, i, j):
    """Character spans are in the original sentence, before punctuation folding."""
    for m in PERSON_START.finditer(surface):
        start, end = m.span('who')
        if max(i, start) < min(end,j):
            return True
    return False


def name_change(x,y):
    if len(x) != len(y) or len(x)>480:
        return False
    diffs = [i for i,(a,b) in enumerate(zip(x,y)) if a!=b and clean(a)!=clean(b)]
    if not diffs:
        return False
    for i in diffs:
        if personal(x,i,i+1) and personal(y,i,i+1):
            return True
        # A homophone can be written with an uncommon surname on one side.
        if (personal(x,i,i+1) or personal(y,i,i+1)) and any(
                s[i:i+n] in s[:i] or s[i:i+n] in s[i+n:]
                for n in (2,3) for s in (x,y) if i+n<=len(s)):
            return True
    return False


def intact(editor, text, history, proposed):
    x, y = clean(text), clean(proposed)
    if len(x) == len(y):
        return name_change(text,proposed)
    i,j,k = changed_region(x,y)
    if i!=j or not 1 <= k-i <= 8:
        return False
    gap = y[i:k]
    pair = g.links(text, history, i, j, gap)
    if not pair:
        return False
    s, donor, at, left, right, _ = pair
    if LABEL.search(donor+s) or g.opposed(s,donor):
        return True
    if not left or not right:
        return False
    abbr = s[at-left:at+right]
    word = abbr[:left]+gap+abbr[left:]
    idx = editor.index
    before = g.prefix_evidence(idx, abbr, left)
    after = g.suffix_evidence(idx, abbr, left)
    joint = g.joined(idx, abbr, left)
    start = g.joined(idx, word, left)
    end = g.joined(idx, word, left+len(gap))
    # Chinese noun phrases often retain a two-character modifier and a
    # shorter head noun. Missing intervening modifiers leave no fracture.
    if left < 2:
        return False
    if start>=7 and joint<6 and (before<7 or left>=3 and end>=7):
        return False
    if end>=6 and after<5 and joint<6 and (right>=2 or DEPENDENT.search(gap+abbr[left:])):
        return False
    if left>=3 and start>=5 and end>=7 and before<=8 and not joint:
        return False
    # A clipped modifier can end a syllable inside a longer compound
    # while the following head is itself a valid noun. Verify the gap
    # again without exposing the preceding sentence to the scorer.
    if (left>=3 and right>=2 and not before and not joint and after>=7
            and g.prefix_evidence(idx,abbr,left-1)>=6 and not NUMBER_ROOT.search(abbr)
            and not PRONOUN.search(abbr[left-1]) and len(gap)>=2):
        test=g.local_score(editor,s,at,gap)
        if test and gate.gain(test)>=10:
            return False
    if (left>=2 and right>=2 and not after and not joint and before>=7
            and end>=5 and not NUMBER_ROOT.search(abbr)
            and g.suffix_evidence(idx,word,left+len(gap)-1)>=5):
        test=g.local_score(editor,s,at,gap)
        if test and gate.gain(test)>=8:
            return False
    if left==2 and min(start,end)<5:
        return True
    if before>=6 and start<6:
        return True
    if min(before,after)>=6 and min(start,end)<6:
        return True
    if joint>=6 and (not start or not end):
        return True
    if len(abbr)>=3 and not max(start,end):
        return True
    return False


def candidates(editor, text, history):
    """Only unambiguous, locally unknown single-letter substitutions."""
    cut = [m.end() for m in BREAK.finditer(text) if text[m.end():].strip()]
    pos = cut[-1] if cut else 0
    source = (history+'。'+text[:pos]).strip('。；; \r\n')
    body = text[pos:]
    if not source or len(source)>94 or len(body)>72:
        return
    idx = editor.index
    targets = {}
    for width in (5,4,3):
        for span in PART.finditer(source):
            for i in range(span.start(),span.end()-width+1):
                word = source[i:i+width]
                if PRONOUN.search(word) or source.count(word)!=1:
                    continue
                for h, ch in enumerate(word):
                    if lexical19.frequency(editor,word,h)<8:
                        continue
                    key = word[:h]+'_'+word[h+1:]
                    targets.setdefault(key,[]).append((i,word,span,h))
    if not targets:
        return
    for span in PART.finditer(body):
        clause = span[0]
        for width in (5,4,3):
            for i in range(len(clause)-width+1):
                heard = clause[i:i+width]
                for h, ch in enumerate(heard):
                    key = heard[:h]+'_'+heard[h+1:]
                    if key not in targets or len(targets[key])!=1:
                        continue
                    start,word,origin,t = targets[key][0]
                    if ch == word[h] or idx.distance(ch,word[h])!=0:
                        continue
                    at = i+h
                    off = pos+span.start()+at
                    if (lexical19.frequency(editor,clause,at) or body.count(heard)!=1 or
                            heard in source or word in body or g.opposed(origin[0],clause)
                            or personal(text,off,off+1) or personal(source,start+h,start+h+1)):
                        continue
                    yield off,word[h],clause,at,origin[0],start+t-origin.start()


def restore(editor,text,history):
    merged = history+'。'+text
    if (len(merged)>144 or CONTENT.search(merged) or STOP.search(merged) or LABEL.search(merged)
            or any(p.search(merged) for p in (literal.EXACT,literal.TITLE,gate.NO_EDIT,
                gate.DISCONNECT,gate.TITLE,refer19.BLOCK,refer19.SPEAKER,refer19.PAIR,respect19.EXACT))):
        return
    anchors = list(candidates(editor,text,history))
    if not anchors or len({(i,c) for i,c,*_ in anchors})!=1:
        return
    i,char,clause,at,source,k = anchors[0]
    local = gate.masked(editor,clause,at,char)
    donor = gate.masked(editor,source,k,text[i])
    if (not local or not donor or local[0]<10 or local[1]<-.45
            or donor[0]>-7 or donor[1]-donor[0]<-.85):
        return
    value = text[:i]+char+text[i+1:]
    if (name_change(text,value) or respect19.different(text,history) or
            relations19.distinction(text,history) or relations19.veto(text,value,history)):
        return
    return respect19.check(editor,text,history,(value,dict(contextSpelling=1,independentMasks=1)))


OUTCOME = re.compile(
    r'^(?:怎么(?:办|了|弄|找|领|改|取|查|用)|为什么|有没有|没有|找不[着到]|在哪[里儿]|'
    r'啥时候|什么时候|过[期时]|失效|无效|丢失|损坏|坏了|掉了|没了|丢了|'
    r'不[见够]了|不能用|打不开|看不清|显示不|打不[出开]|一直|出了|出现|出错|报错|漏[水气电]|断[开连]|'
    r'找谁|还剩|放哪|放在|寄[到给]|交到|能[不否]|有没|不[对是]|用完|还[有要能]|还没|都[没不]|要不要)')
SCOPE = re.compile(r'说法|简写|换了|改了|新的|上[一个]|这[一批]|代称|改[为用]|改口|部分|之前|同时|旧[的款]|后者|那个谁|变更|后面|另|不一样|原样|保留|换个|省略|简称|特意|故意|能不能改|要不要改|具体指|显然不是|并非|并不是|区别')
NOUN = re.compile(
    r'(?:器件|制品|装置|组件|软件|工具|终端|用品|设备|仪器|材料|传感器|配件|'
    r'程序|数据|报告|附件|信息|文件|证书|清单|系统|凭证|表格|单据|说明|照片|目录|卡片|'
    r'封面|贴纸|产品|接口|音频|方案|包装|物品|凭条|发票|通知|条码|标签|'
    r'记录|列表|内容|页面|证明|模[块型]|硬件|手册|光盘|图纸|指南|'
    r'许可证|借阅证|入场券|通行证|会员卡|资格证|工作证|学生证|保修卡|门禁卡)$')


def ending(editor, text, history, trace):
    if (len(text)>94 or not gate.allowed(editor,text,history,trace)
            or SCOPE.search(history+text) or LABEL.search(history+text)):
        return
    cuts = [m.end() for m in BREAK.finditer(text) if text[m.end():].strip()]
    pos = cuts[-1] if cuts else 0
    source = (history+'。'+text[:pos]).strip('。；; \r\n')
    tail = re.split('[，。；！？,;!?\\n]',source)[-1]
    body = text[pos:]
    clause = PART.match(body)
    if not clause or not 5 <= len(tail) <= 36 or not NOUN.search(tail):
        return
    s = clause[0]
    idx = editor.index
    spans = []
    for i in range(3,min(len(s)-1,10)):
        if not OUTCOME.match(s[i:]):
            continue
        anchor = s[i-3:i]
        if (source.count(anchor)!=1 or body.count(anchor)!=1 or anchor not in tail or
                len(set(anchor)-refer19.COMMON)<2 or gate.COMPLETE.search(anchor) or
                gate.UNSAFE_LEAD.match(anchor) or gate.SAFETY.search(anchor)):
            continue
        prefix,_,value=tail.partition(anchor)
        if (not 2<=len(value)<=8 or value[0]==s[i] or len(set(value))<2
                or not NOUN.search(anchor+value) or gate.BOUNDARY.search(value)
                or gate.GRAMMAR.search(value) or gate.SAFETY.search(value)
                or any(value.endswith(s[i:i+n]) for n in range(1,4))
                or g.joined(idx,s[:i]+value,i)<8 or g.opposed(tail,s)
                or g.NAMES.search(anchor+value) or g.SITE.search(value)
                or personal(s,i-1,i) or (i>3 and s[i-4]!=prefix[-1:])):
            continue
        # A high-scoring long name alone is insufficient. Verify a broken
        # junction independently in this clause before proposing a change.
        part = gate.clipped(editor,s,i,value,False)
        if not part:
            continue
        scores = g.local_score(editor,s,i,value)
        if (not scores or gate.gain(scores)<13
                or min(scores[2:]) < -1.5 or min(scores[:2])>-9):
            continue
        spans.append((pos+i,part))
    if len(spans)!=1:
        return
    import polish19
    i,part=spans[0]
    proposed=text[:i]+part+text[i:]
    if (relations19.veto(text,proposed,history) or polish19.competing(text,proposed,history)
            or not polish19.permit_identity(text,proposed) or g.shorthand(editor,text,history,proposed,trace)):
        return
    flags=dict(textRestored=1,textMulti=1,textCharacters=len(part),subjectComplete=1,
               maskedSupport=1,referenceCopy=1,externalContext=int(bool(history)))
    return respect19.check(editor,text,history,(proposed,flags))


def review(editor,text,history,result):
    y,trace=result
    if (not isinstance(y,str) or not isinstance(history,str) or not text.strip()
            or len(text)>480 or len(history)>384 or any(v for k,v in trace.items() if 'fallback' in k.lower())):
        return result
    if y!=text:
        if intact(editor,text,history,y):
            return text,dict(keepOriginalSpan=1)
        return result
    if not history and (len(text)<10 or not BREAK.search(text[:-1])):
        return result
    if not any(trace.get(k) for k in PRESERVE):
        revised=restore(editor,text,history) or ending(editor,text,history,trace)
        if revised:
            return revised
    return result
