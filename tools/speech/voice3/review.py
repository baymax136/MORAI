"""User-initiated second listen. Output is never spliced into either text box."""
from difflib import SequenceMatcher
import hashlib
import re

from speech import utter
from notation import compact, QUOTED, LITERAL
from audio18 import views

HAN=re.compile(r'[一-鿿]{1,8}')


def token(pcm):
    return hashlib.sha256(pcm).hexdigest()


def alternatives(rec,pcm,original):
    audio=iter(views(pcm))
    next(audio)
    second=utter(rec,next(audio))
    if not second or compact(second)==compact(original):
        return []
    third=utter(rec,next(audio))
    return [second,third]


def changes(original,extra):
    """Agree locally even if the rest of the segment has other differences."""
    x=compact(original)
    if not x or len(x)>300 or QUOTED.search(original) or LITERAL.search(original):
        return []
    if len(extra)!=2 or not all(extra):return []
    hits=None
    for view in extra:
        y=compact(view)
        align=SequenceMatcher(None,x,y,autojunk=False)
        if not y or len(y)>325 or align.ratio()<.72:
            return []
        edits=align.get_opcodes()
        accepted=set()
        for j,(tag,a,b,u,v) in enumerate(edits):
            if tag not in ('insert','replace') or v-u<b-a or b-a>3:continue
            if not HAN.fullmatch(y[u:v]):continue
            if b>a and not HAN.fullmatch(x[a:b]):continue
            if v-u==1 and y[u:v] in '了啊呀嗯呃哦的地得嘛呢吗吧哈儿':continue
            if tag=='replace' and v-u==b-a and v-u>2:continue
            left=edits[j-1][2]-edits[j-1][1] if j and edits[j-1][0]=='equal' else 0
            right=edits[j+1][2]-edits[j+1][1] if j+1<len(edits) and edits[j+1][0]=='equal' else 0
            if not (left>=2 and right>=2 or (a==0 and right>=5) or (b==len(x) and left>=5)):
                continue
            if left+right<6:continue
            if tag=='insert' and (x[:a].endswith(y[u:v]) or x[a:].startswith(y[u:v])):continue
            accepted.add((a,b,y[u:v]))
        hits=accepted if hits is None else hits.intersection(accepted)
    out=[]
    for a,b,word in sorted(hits):
        left,right=x[max(0,a-7):a],x[b:b+7]
        out.append(dict(kind='疑似漏字' if b-a<len(word) else '听法不同',
                        before=left+'〔'+(x[a:b] or '空')+'〕'+right,
                        after=left+'〔'+word+'〕'+right,
                        start=a,end=b,word=word))
    return out


def inspect_audio(rec,pcm,source,spans,notify):
    lines=source.split('\n')
    if len(lines)!=len(spans):
        raise ValueError('分段与原始初稿不匹配')
    result=[]
    for i,(line,(lo,hi)) in enumerate(zip(lines,spans,strict=True)):
        notify('checking',part=i+1,count=len(lines))
        extra=alternatives(rec,pcm[lo:hi],line)
        for item in changes(line,extra):
            item.update(lo=lo//32,hi=hi//32)
            result.append(item)
    return result
