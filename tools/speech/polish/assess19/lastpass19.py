"""Last, conservative pass over the optional revision preview only."""
import re

import closingcheck19 as check
from pairedchange19 import slots,final_pass,restart,evidence,SWAP
import restartcheck19
from boundaries19 import DECISION,ABANDONED,SEPARATE,CITATION,STAKE

_BLOCKED = ('verbatim','keepLiteral','keepIdentity','disputedIntent','keepArguments',
            'reported','reportedSpeech','keepSpeaker','keepTerm','spokenTime')
_INSTRUCTION = re.compile(
    r'念一|别[动删漏]|全[部记录]|同音|谐音|字面|一个字|喊[着道]|说了[一二两三]|留着|保留|照[原着录]|原封|别帮|'
    r'据[我说]|要原|读音|原声|同样|必须|提醒过|对照|话筒|下一[句行段]|别整|一字|别省|录音|加上|模仿|'
    r'练习|复读|停顿|口音|音调|形容|台[本词]|说了[两三四]|次数|[先后]一句|人名|假设|第一人|口供|审讯|客户说|'
    r'给我的|没想清楚|请[记录]|别算|有人|不确定|我[说念]的是|不确定|暂缓|问过|先不|有条件|我说过|我听说|能否|'
    r'口诀|拼[写音]|逐[条句字个]|保[持存]|故意|直接引用|前一句|小[一-鿿](?:说|讲|问)|不对劲|应当|不能动|'
    r'要[求留]|实录|原[Vv版]|会议纪要|题干|抄|如实|命令|多处|排比|名称|暗号|[；;“”‘’「」『』()（）"《》]')
_EMPHASIS = re.compile('说两遍|强调|真的|真的是|千真万确|反复|务必|确实是|尤其|我是说我|我说[，,]|大声|意思是|原意|语气|(?:最|很|更|特[别殊]|非常)重要|(?:两[次遍]|几次|每次|二者|前后)(?:都|都得|都要)|刻意|特意|着重|重点|关键词|哪句话')
_CUE = re.compile(r'[，,。]|呃|不是|不对|说错|记错|搞错|弄错|改成|改为|是(?:早上|晚上|上午|下午|白天|夜间)是')


def revise(editor,text,result,*,context='',terms=(),audit=None,plans=None):
    value,meta=result
    if (not isinstance(text,str) or not isinstance(value,str)
            or any(v and 'fallback' in k.lower() for k,v in meta.items())):
        return result
    kept=check.validate(text,result)
    # Reconsider only a rejected assembly or a stale approximation. Never
    # collapse a successful prior edit into a second, unverified operation.
    if kept[0]!=text and not (check.APPROX.search(value) and '确' in text):
        return kept
    if (not 6<=len(text)<=94 or not _CUE.search(text) or not check.safe(text,context,terms,audit)
            or any(meta.get(k) for k in _BLOCKED)
            or not re.fullmatch(r'[一-鿿\d。！!，,？?、]+',text)
            or check.STOP.search(text) or CITATION.search(text)
            or _INSTRUCTION.search(text) or ABANDONED.search(text)):
        return kept
    if (value==text and not meta.get('keepRecord') and not _EMPHASIS.search(text)
            and not re.search('错了|先别|前面|改成|取消|算了|反了|不对|记错|说错|等等|等一下',text)):
        copy=restartcheck19.fragment(text) or (not check.CORRECT.search(text) and '大概' not in text and restartcheck19.onset(text))
        if copy and not check.partial(text,copy) and len(copy)>=5:
            return copy,dict(explicitRevision=1,sourceProjection=1,interruptedCopy=1)
    # Reversing a stated pair and reusing an ordinal key are handled
    # separately. The ordinary full-turn safety veto remains in force.
    check_text=re.sub('[，,。]'+SWAP+'[，,]','，更正，',text)
    check_text=check.OWNER.sub('同项',check_text)
    if ('大概' in text or DECISION.search(check_text) or SEPARATE.search(check_text) or check.LATER.search(check_text)
            or '？' in check_text.split('。')[-1] or '?' in check_text.split('。')[-1] or '、' in text):
        return kept
    choices=[*slots(text),*final_pass(text),*restart(text)]
    if len(choices)!=1:
        return kept
    pick=choices[0]
    if (meta.get('keepRecord') and pick.tag!='twoFields'
            or kept[0]!=text and pick.tag!='exactCount'
            or not max(5,.24*len(text))<=len(pick.out)<len(text) or check.partial(text,pick.out)
            or any(pick.out.count(c)>text.count(c) for c in set(pick.out) if '\u4e00'<=c<='\u9fff')):
        return kept
    if plans is None:
        if not hasattr(editor,'heads') or not all(k in editor.heads.text for k in ('turn','dialog')):
            return kept
        from argument19 import Evidence
        plans=Evidence(editor,text).plans()
    if evidence(pick,plans):
        return pick.out,dict(explicitRevision=1,agreementHeads=2,**{'confirmed_'+pick.tag:1})
    return kept

