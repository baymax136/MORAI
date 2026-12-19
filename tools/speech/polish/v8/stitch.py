"""Accept only acoustic joins that can be attached to the exact current draft."""
from difflib import SequenceMatcher
import hashlib
import math
import re
import numpy as np
from engine import PROTECT, REPEAT, NOT, STRONG
from polish import LITERAL
from codec import split

BLOCK=re.compile('强调|举例|口号|口令|是否|不要改|原话|名字|如果|要是|哪怕|否则|而且|还是|只是|也要|也得|重复|的意思|的目的|的原因')
EXCLAIM=re.compile('^(?:好的?|注意|快点?|慢点?|真的|非常|小心|谢谢|对的?|可以|再见|好好|太好了|等一等|等一下|等等|走吧|拜拜|看看|来吧)$')


def token(left,right,pcm):
    # Match the window actually handed to decode(), including the current transcript.
    a,b,c,d=[math.floor(t*16+.5) for t in (
        max(left['start'],left['end']-5300),left['end'],right['start'],min(right['end'],right['start']+6200))]
    f=hashlib.sha256('\0'.join([left['text'],right['text'],*map(str,(a,b,c,d))]).encode())
    f.update(memoryview(pcm)[2*a:2*b])
    f.update(memoryview(pcm)[2*c:2*d])
    return f.hexdigest()


def clipped(x):
    k=len(x)//320
    if k<10:
        return False
    e=np.sqrt((x[-320*k:].astype('f').reshape(k,320)**2).mean(1))
    return e[-3:].max()>max(90,.105*np.percentile(e,85)) and np.count_nonzero(e[-5:]>90)>=2


def open_prefix(a,b,c,cut,delay):
    """Verify a complete repeated prefix, including two following lexical anchors.
    A dangling determiner or preposition is weak evidence alone. Require an
    exact second take, and never permit dropping a command or a changed value.
    """
    n=len(a)
    if not 6<=n<=20 or not 120<=delay<=1900 or len(b)<n+3 or a!=b[:n]:
        return False
    x=''.join(a)
    tail=''.join(b[n:n+5])
    # Exclude quoted language, sensitive fields and numerical spans. Some
    # common non-numeric uses of 一 are part of an adjective or determiner.
    scope=x+tail
    neutral=re.sub(r'一(?:种|个|些|位|门|件|名|段|项|次|方|部)|十分(?=[一-鿿])','',scope)
    if (PROTECT.search(neutral) or STRONG.search(scope) or REPEAT.search(scope)
            or re.search('别|不得|不许|不要|必须|禁止|勿|取消|并非|要不要|是否|能否|密码|账户|合同|金额|端口|编号|原话|强调|反复|重复|如果|否则',scope)
            or re.match('的意思|的原因|的同事|也要|可就|还要|的时候|就是指',tail)):
        return False
    # Only grammatical fragments can cross a negation. The continuation must
    # repeat it exactly, without a second negation or an opposing condition.
    dangling=re.search('(?:[这那某][个条次种项份张本段位台件]|[在把向跟与为的将对从被]|因为|通过|根据|关于|正在|看似|已经|以及|一)$',x)
    if NOT.search(x) and (not dangling or NOT.search(tail)):
        return False
    if not cut and not dangling:
        return False
    if not dangling and n<9:
        return False
    anchor=b[:n+2]
    for j in (0,n,n+1):
        if c[j:j+len(anchor)]==anchor and (j==0 and cut or j and c[:n]==a):
            return True
    return False


def decide(a,b,c,cut,delay):
    """Return the count of tokens to remove at the *end* of a. Never copy ASR text."""
    if len(c)<4 or not a or not b or delay>2400 or delay<0:
        return 0
    for n in range(min(20,len(a),len(b)-2),0,-1):
        x=a[-n:]
        if n!=len(a) and (n<3 or delay>1500):
            continue
        prefix=b[:n]
        s=''.join(x)
        follow=''.join(b[n:n+5])
        if (PROTECT.search(s) or NOT.search(s) or STRONG.search(s) or EXCLAIM.fullmatch(s)
                or BLOCK.search(s+follow) or re.search(r'的|原因|也|还|才能|都|就要',follow[:1]) and n<4):
            continue
        if s.endswith(('我','你','他','她','它','们')) and follow.startswith('的'):
            continue
        same=x==prefix
        if n==1 and (not cut or delay<100 or s not in '我你他她它这那就有要可但因还如所然在'):
            continue
        if n<3 and not cut:
            continue
        # A clipped final syllable can be transcribed differently in isolation.
        # Require joint evidence for the second take and the shared beginning.
        options=[n]
        if not same:
            if not cut or n<2 or x[0]!=prefix[0] or n!=len(a):
                continue
            options=[m for m in (n,n-1,n+1) if 1<=m<=len(b)-2 and
                (x[:-1]==b[:n-1] or n>=4 and SequenceMatcher(None,x,b[:m],autojunk=False).ratio()>=.77)]
        if not (cut or same and n>=4 and delay>=180):
            continue
        for m in options:
            anchor=b[:min(m+3,len(b),12)]
            if len(anchor)<min(m+2,7):
                continue
            # The second take has to occur verbatim in the new decoding. Either
            # it already absorbed the first take, or only a similar stub precedes it.
            for j in range(min(len(c)-len(anchor),n+2)+1):
                if c[j:j+len(anchor)]!=anchor:
                    continue
                if n==len(a) and (j==0 or SequenceMatcher(None,c[:j],x,autojunk=False).ratio()>=.65):
                    return n
                if n<len(a) and j>=2 and a[-n-2:-n]==c[j-2:j] and same:
                    return n
    return 0


def joins(segments,pcm,reviews,stats):
    words=[split(p['text'])[0] for p in segments]
    offsets=np.cumsum([0]+list(map(len,words))).tolist()
    raw=np.frombuffer(pcm,dtype='<i2')
    used=set()
    if not isinstance(reviews,dict) or not isinstance(reviews.get('rows'),list):
        return
    for row in reviews['rows'][:12]:
        if not isinstance(row,dict):
            continue
        i=row.get('i')
        if type(i)!=int or not 0<=i<len(words)-1 or i in used or i+1 in used:
            continue
        left,right=segments[i:i+2]
        if row.get('id')!=token(left,right,pcm):
            stats['stale']+=1
            continue
        heard=row.get('heard')
        if not isinstance(heard,str) or not 0<len(heard)<=512 or row.get('timeout') or row.get('failed'):
            stats['missed']+=1
            continue
        stats['listened']+=1
        text=left['text']+right['text']
        if (LITERAL.search(text) or REPEAT.search(text) or re.search('[？！!?:：；;]',left['text'])
            or '\n' in left['text'] or not words[i] or not words[i+1]):
            continue
        a,b=words[i:i+2]
        cut=clipped(raw[round(left['start']*16):round(left['end']*16)])
        delay=right['start']-left['end']
        c=split(heard)[0]
        k=decide(a,b,c,cut,delay)
        if not k and open_prefix(a,b,c,cut,delay):
            stats['confirmedPrefix']+=1
            k=len(a)
        if not k:
            continue
        if any(p in '。！？；' for p in split(right['text'])[1][:k] if p):
            continue
        used.update([i,i+1])
        stats['rejoined']+=1
        yield offsets[i+1]-k,offsets[i+1]
