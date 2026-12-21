"""Post-decision preservation guard. Does not generate any wording.

Kept separate from proposal generation for paired before/after auditing.
"""
import re
from collections import Counter
from phonetic13 import clean

NAMING=re.compile(r'(?:名叫|就叫|叫做|称作|写作|署名(?:为|是)?|取名|地名是|店名是|原名|学名|昵称|网名|路叫|街叫|站叫|小区叫|村叫|店叫|名字叫|名字是|登记的是|证件上是|拼作|叫(?=[一-鿿]{1,7}(?:路|街|巷|镇|村|城|站|湾|桥|河|山|湖|塔|楼|里|苑|园|广场|酒店|小区)))')
STOP=re.compile('[，,。；;？！!?]')
RECALL=re.compile(r'^[哎哦啊嗯呃唉噢]{0,2}(?:(?:我)?(?:刚才|刚)?(?:说|念|讲|记)?(?:反了|错了)|不对|不|不是|口误|改一下|更正一下)$')
DIRECTION=re.compile(r'(?:左|右|东|南|西|北|上|下|内|外|前|后)(?:边|面|侧|方|口|门|角)')
MOVE=re.compile(r'(?:回到|赶到|前往|去|来|到|从|在)([一-鿿]{2,8})$')
NEG=re.compile(r'没(?:有)?|不(?:用|要)?|未|别|无需|不能|不许|不得|禁止')
REJECT=re.compile(r'(?:今天|暂时|这次|现在|决定|还是|先|干脆|最后|又|临时)(?:先|就|都)?(?:不|取消|不再|不用|别|没)')
TIME=re.compile(r'(?:周|星期|礼拜)[一二三四五六日天]|(?:[一二两三四五六七八九十百0-9]+)(?:点半|点|号|分|时)|今天|明天|后天|昨天')


def faithful(text,result):
    value,flags=result
    if value!=text and NAMING.search(text) and clean(value)!=clean(text):
        return text,dict(keepNamedForm=1)
    return result


def lost_scope(text,value):
    """Reject contradictory previews and sentence-local edits losing a shared location."""
    original=[s for s in STOP.split(text) if s]
    clauses=[s for s in STOP.split(value) if s]
    if not original or not clauses:return False
    for j in range(1,len(original)-1):
        first,cue,last=original[j-1:j+2]
        if not RECALL.fullmatch(cue):continue
        if '反' in cue or NEG.search(first+last):
            plain=NEG.sub('',first)
            new=NEG.sub('',last).lstrip('是')
            if new and len(new)>=3 and (new in plain or plain in new) and bool(NEG.search(first))!=bool(NEG.search(last)):
                if last not in value or first in value:return True
        # If a second correction reuses the same action, a final
        # reversal cannot silently keep the first clause's negative.
        for m in NEG.finditer(first):
            action=first[m.end():].rstrip('了吧')
            if len(action)>=2 and action in last and m[0]+action in value and m[0]+action not in last:return True
        d1,d2=DIRECTION.search(first),DIRECTION.search(last)
        if d1 and d2 and d1[0]!=d2[0]:
            source=first[:d1.start()]
            m=MOVE.search(source)
            if m and m[1] not in value:return True
        # A bare replacement lacks its own destination. An original
        # location plus a displaced activity must not both disappear.
        if re.fullmatch(r'(?:是|改成|换成)[一-鿿]{2,4}',last):
            motion=re.search('(?:去|到|在|来|回)([一-鿿]{2,6})([一-鿿]{2})$',first)
            if motion and motion[1] not in value and motion[2] not in value and motion[1] not in last:
                if not re.search(r'取消|整句|地方|地点|地址|换个|改去|改到',text):return True
    if len(original)>=4 and REJECT.search(original[-1]) and TIME.search(''.join(original[:-1])):
        if any(m[0] not in original[-1] and m[0] in value and re.search('点|号|时|周|星期',m[0])
               for m in TIME.finditer(''.join(original[:-1]))):return True
    return False


def preview(text,result):
    out,flags=result
    if isinstance(text,str) and isinstance(out,str) and out!=text and len(text)<=240 and lost_scope(text,out):
        return text,dict(keepFinalScope=1,revisionDeferred=1)
    return result
