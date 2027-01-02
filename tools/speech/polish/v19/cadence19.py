"""Recover a repair separated by ASR punctuation. Explicit preview only.

No candidate may silently choose the affirmative reading of a connected
negation. Every proposal goes back through the learned pointer decoder and
the original text guards. All inserted lexical material has to be in the draft.
"""
import re
from collections import Counter
from audio18 import clean
import clauses19
import scope19
import settle19
import discourse19

FILL='啊呀嗯呃哦诶哎哟噢唉欸唔哈'
CUE=(r'(?:等一?下|等会儿?|等等|不对(?!劲)|改成|换成|改为|更正|'
     r'(?:我|刚才|我刚才)?(?:说|记|讲|弄|念|报)(?:反|错|差|岔|混)了?|'
     r'算了(?=[，,。])|我收回|不(?=[，,。])|等一等|口误|最终|'
     r'最后(?:就|决定|定|改|选|用|一共))')
STRONG=re.compile(CUE)
UNSAFE=re.compile(r'另一次|再来一次|第一次是|第二次是|举个例|句子|听写|字面|称呼|对话|转述|原文|台词|'
                  r'两个版本|写了.{0,5}次|选项|先说|后说|我听见|转告|我没说|说的没错|'
                  r'不对称|不对付|不对劲|不是[^，。；,\s]|不对[呀吗吧呢]|[？！]\s*(?:你|他|她|是不是)|'
                  r'什么时候|是否|怎么|到底|谁|哪个|可不可以|不然|假如|否则|除非|已经说好|答应了|'
                  r'([你我他她])说.{0,12}([你我他她])说|(?:老|小|阿)[一-鿿](?:说|讲|告诉|刚才说)|'
                  r'第[一二三四五六七八九]|原话|话筒|重复一遍|提问|顺口溜|采访|举例|念一遍')
CHANGE=re.compile(r'(?:我|你|他|她|它|我们|咱们|他们|你们|她们)(?:已经|还没|自己|得|需要|想|会|要|也要|只能|必须|最近|刚才)')
RESULT=re.compile(r'(?:(?:刚|又|还|新|临时|最近|突然|后来|另外|额外|再)(?:加|多|少|来|到|走|增加|减少|加入)|'
                  r'(?:不够|太多|多了|少了|又有|还有)(?:[一二三四五六七八九十两\d]))[一-鿿\d]{1,9}')
LIMIT=re.compile(r'[一-鿿]{1,6}太[一-鿿]{1,3}(?=[得的]|[，,。；;])')
END=re.compile('[，。！？；;,.!? ]+')
REVERSAL=re.compile(r'([我你他她])(教|帮|陪|找|给|带|请|替|问|接|送|跟)([我你他她])([一-鿿]{2,8})(?=[，,。！？；;])')
CORRECT=re.compile(r'(?:讲|说|弄|记)反了?|说颠倒|顺序反')
PROTECTED=re.compile('必须|不许|不要|别忘|记得|提前|只许|不准|不可|不能|这次|照旧|保留|不用动|换句话说')


def intact(text,answer):
    """An elided object or reason can survive a retraction of its subject."""
    if not answer or text==answer or not discourse19.keep(text,answer):
        return False
    if CORRECT.search(text):
        for m in REVERSAL.finditer(text):
            if m[1]==m[3]:
                continue
            reverse=m[3]+m[2]+m[1]
            obj=m[4].rstrip(FILL)
            if len(obj)>=2 and reverse in answer and reverse in text[m.end():] and obj not in answer:
                return False
    if any(z not in answer for z in RESULT.findall(text) if len(z)>=4):
        return False
    if any(z not in answer for z in LIMIT.findall(text) if len(z)>=3 and (z+'的' in text or z+'得' in text)):
        return False
    return True


def reason(text,out):
    """Recover a complete reason between a pause and an explicit final tally."""
    if not out or out==text or not re.search('最后|最终|一共|总共',text):
        return out
    found=[]
    for m in END.finditer(text):
        next_part=text[m.end():]
        parts=END.split(next_part)
        if len(parts)<2 or not re.match('最后|最终|一共|总共',parts[1]):
            continue
        clause=parts[0].lstrip(FILL)
        if (4<=len(clause)<=12 and RESULT.fullmatch(clause) and clause not in out and
                not re.search('不|没|别|能|要|我|你|他|她|改|换|还是|就|了吧|吗|呢|或者',clause)):
            found.append(clause)
    if len(found)==1 and not RESULT.search(out):
        return found[0]+'，'+out
    return out


def readings(s):
    # The final punctuation belongs to the outside sentence, not the cue.
    value=re.sub('[。；;！？,?!：]','，',s[:-1])+s[-1]
    compact=re.sub('['+FILL+']+，(?='+CUE+')','，',value)
    compact=re.sub('，['+FILL+']+，','，',compact)
    compact=re.sub('，['+FILL+']+(?='+CUE+')','，',compact)
    compact=re.sub('，+','，',compact)
    # Repair an unpunctuated *explicit* rejection. Never split 不是B.
    slots=re.sub(r'(?<=[一-鿿])(?=(?:不对|我说反了|我说错了|我收回)[，,])','，',compact)
    spoken=re.sub('，(我?)说差了，',r'，\1说岔了，',slots)
    joined=re.sub(r'，(['+FILL+r'])，(?='+CUE+r')',r'，\1',value)
    for v in dict.fromkeys([value,compact,spoken,joined]):
        if v!=s:
            yield v


def restore(editor,text,propose,disciplined,protected):
    if (not 8<=len(text)<=94 or '\n' in text or not STRONG.search(text)
            or UNSAFE.search(text) or protected(text)
            or text.count('？')+text.count('?')>1):
        return
    results={}
    source=Counter(clean(text))
    for reading in readings(text):
        if protected(reading):
            continue
        candidate=propose(reading,editor.score('revision',reading))
        if not candidate:
            continue
        y,stats=candidate
        if (stats['revisionConfidence']<.91 or stats['revisionBoundary']<-.38 or
                len(clean(y))<5 or not intact(text,y) or not disciplined(text,y) or
                not clauses19.maintain(text,y) or not scope19.allows(text,y) or
                not settle19.maintain(text,y) or Counter(clean(y))-source or
                any(item not in y for item in PROTECTED.findall(text)) or
                any(item not in y for item in CHANGE.findall(text))):
            continue
        if (re.search(r'(?:带|拿|领|找|接|看|给|叫)[你我他她它](?:得|要|必须|应该|可能)',y)
                or re.search(r'(?:在|到|从)(?:等|带|换|找|收|送)(?:[小老阿]|你|我|他|她)',y)):
            continue
        results.setdefault(clean(y),[]).append((y,stats))
    if len(results)!=1:
        return
    group=next(iter(results.values()))
    out,stats=max(group,key=lambda p:p[1]['revisionConfidence']+.05*p[1]['revisionBoundary'])
    if len(group)<2 and (stats['revisionConfidence']<.98 or stats['revisionBoundary']<-.20):
        return
    return out,dict(stats,sentenceRepair=1,renderings=len(group))

