"""Scoped first-person amendments in longer explicit revision requests.

Segment only at a hard stop. Each changed value must name a unique typed
slot in the immediately preceding clause. A second correction must either
belong to a different role, or explicitly settle the same one again.
Untouched spans are spliced from the input, including all line breaks.
"""
from dataclasses import dataclass
import re
import across19 as across
import revise19 as rev
import projection19 as guard

PIECE=re.compile(r'[^。！；;!\n]+(?:[。！；;!]\n?|\n|$)')
UNSAFE=re.compile(r'[?"？“”‘’「」『』《》\[\]【】（）()…:：]|'
    r'示范|示例|教程|练习|例子|剧本|原[话文]|引号|现场录音|说话人|主持人|采访|发言|台词|念给|读给|'
    r'举例|倒数|记得吗|意见|不同意|两人|两段|两句|未定|暂定|候选|早先|原先|原本|此前|回忆|重现|'
    r'没说|没错|还没|取消|无效|作废|别用|不要|并非|只是|其实|也许|假设|如果|假如|万一|'
    r'退回|恢复|撤回|撤销|收回|再想|再确认|核实|保持|改回|先前|另[有一个]|无关|打比方|'
    r'转述|有人|小[一-鿿][说讲问]|[他她您你]|大概|左右|至少|至多|上下浮动|差不多|'
    r'以.{1,12}为准|为例|举个|问我|听[见说到]|[甲乙丙丁][，,]|我猜|我以为|我记得|领导|说法|消息|通知')
UNRELATED=re.compile(r'说|讲|念|读|报道|提到|回答|答复|录音|确认|不[是要许行]|没[有完]|变更|不变|'
                    r'前[者后]|后者|之一|各自|分别|错|改|换|另外|例[句子]|原来|本来|示意|还要|最终|最后')
LEAD=re.compile(r'^(?:应该是|是|一共|改成|换成|改为|改到|定在)')
FINAL=re.compile(r'^(?:这回|最终|最后|现在)(?:确定|确认|就定|决定)(?:是|为|改到|在|用|要)?[，, ]?')
PAUSES='。；！;!\n'
TYPES={'clock','date','month','amount','axis','colour','size'}


@dataclass(frozen=True)
class Change:
    result:str
    kind:str
    before:str
    after:str
    left:str
    right:str


def resolve(editor,initial,correction,*,chain=False):
    ending=correction[len(correction.rstrip(PAUSES)):]
    phrase=correction.rstrip(PAUSES)
    cue=across.OPEN.match(phrase)
    if not cue:
        return
    content=phrase[cue.end():]
    settled=FINAL.match(content) if chain else None
    if settled:
        content=content[settled.end():]
    if chain and not settled:
        return
    if not 1<=len(content)<=14 or across.CUT.search(content):
        return
    lead=LEAD.match(content)
    answer=content[lead.end():] if lead else content
    prior=initial.rstrip(PAUSES)
    if (not 3<=len(prior)<=42 or not answer or re.search(r'[，、, ]|不|先别|否|没|无|另|可能|或|已经|之后|以前',prior)
            or any(p.search(prior) for p in (across.FORBID,rev.SLIP,rev.MARKER))
            or guard.same_weekday(prior+'，'+cue[0]+answer)):
        return
    options=set()
    for kind,left,x,y,tail in across.slots(prior,answer):
        if kind not in TYPES or len(left+tail)<2 or x in y or y in x:
            continue
        if (lead and lead[0] in ('定在','改到') and kind not in ('clock','date','month','axis')):
            continue
        # A clock reading also matches a count with the classifier 点.
        # Keep its day period attached and never accept a partial time.
        if kind=='amount' and x.endswith(('点','号','日','年')):
            continue
        if kind=='clock' and any(re.search(r'(?:上午|中午|下午|早上|晚上|凌晨|傍晚)(?:十[三四五六七八九]|二十|1[3-9]|2[0-4])点',v) for v in (x,y)):
            continue
        if kind=='amount' and re.search('近|大约|多|少|差|第|中间|每天|每次|每人|均|每个|按|合计|共计|约莫',prior):
            continue
        if kind in ('clock','date','month'):
            if re.search('到$|从$|至$',left) and re.match('至|到|以前|之前|以后|之后|开始到',tail):
                continue
            if re.search('之前|之后|以前|以后|以[内外]|截至|最[迟晚早]|起算|有效|第|[前后来去]年',prior):
                continue
        if re.search(r'上上|下下|[上下这本]个?(?:周|星期|礼拜)',x) and not re.match(r'[上下这本]',y):
            continue
        if kind=='axis' and y[0] in left+tail:
            continue
        if x in left+tail or y in left+tail or not across.common(editor,left,(x,y)):
            continue
        out=left+y+tail+ending
        if (across.invalid_time(out) or rev.UNSAFE_JOIN.search(out) or
                not guard.valid(prior+'。'+phrase,out)):
            continue
        options.add(Change(out,kind,x,y,left,tail))
    if len(options)==1:
        return next(iter(options))


def scoped(editor,text):
    if not isinstance(text,str) or '我' not in text or not any(m in text for m in PAUSES):
        return
    # Reject empty lines, unsupported scripts,
    # unfinished opening phrases and turns spanning more than one paragraph.
    if len(text)>2400:
        if rev.SLIP.search(text):
            return text,dict(revisionDeferred=1)
        return
    parts=PIECE.findall(text)
    if len(parts)<3:
        return
    at=[i for i,chunk in enumerate(parts) if across.OPEN.match(chunk)]
    if not at:
        return
    hold=text,dict(revisionDeferred=1,paragraphDeferred=1)
    if guard.UNCLEAR.search(text):
        return hold
    # A short correction to the last part of a compound instruction
    # remains in the ordinary span model's context. Its dependency may
    # begin before the immediately preceding sentence.
    if (len(at)==1 and len(text)<=94 and '\n' not in text and at[0] and
            re.search('[，,]',parts[at[0]-1]) and
            not (UNSAFE.search(text) or guard.UNCERTAIN.search(text) or
                 guard.ASK.search(text) or guard.BOUND.search(text) or across.RESET.search(text))):
        return
    if (len(parts)>36 or ''.join(parts)!=text or len(at)>2 or at[0]==0 or
            not re.fullmatch(r'[一-鿿0-9，,。！；;!\n ]+',text) or
            across.invalid_time(text) or any(m.search(text) for m in
                (UNSAFE,rev.RISK,rev.QUOTE,rev.KEEP,rev.SPEAKER,rev.WAIT,guard.BOUND,guard.REFUSED,
                 guard.REPORTED,guard.ASK,guard.UNCERTAIN,guard.BLAME,across.KEEP_FORM,across.ROLE_LABEL,across.RESET))):
        return hold
    touched=set(at)|{i-1 for i in at}
    remainder='。'.join(chunk for i,chunk in enumerate(parts) if i not in touched)
    if (any(r.search(remainder)for r in (UNRELATED,rev.MARKER,rev.SLIP,across.LATER))
            or across.unsafe_tail(remainder)):
        return hold
    changes=[]
    edits={}
    for i in at:
        follow=bool(changes) and i==at[0]+1
        prior=changes[-1].result if follow else parts[i-1]
        changed=resolve(editor,prior,parts[i],chain=follow)
        if not changed or any(x in remainder for x in (changed.before,changed.after)):
            return hold
        if changes:
            first=changes[0]
            if follow:
                if (changed.kind!=first.kind or changed.before!=first.after or first.before==changed.after
                        or (changed.left,changed.right)!=(first.left,first.right)):
                    return hold
            elif (first.kind==changed.kind or first.left==changed.left or
                  any(a in b for a,b in ((first.after,prior),(first.before,prior),
                                         (changed.after,parts[at[0]-1]),(changed.before,parts[at[0]-1])))):
                return hold
        edits[at[0]-1 if follow else i-1]=changed.result
        edits[i]=''
        changes.append(changed)
    result=''.join(edits.get(i,v) for i,v in enumerate(parts))
    return result,dict(explicitRevision=1,roleCheck=1,linkedSentence=1,
                       adjacentRepair=int('\n' in text),scopedValues=len(changes))
