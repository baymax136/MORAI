"""Retrieve one matching phrase from the preceding turns, never edit those turns.

A close topic match justifies running the existing paired-clause model a
second time. It does not authorize completing an abbreviation. A change must
be supported by the exact characters in an earlier mention. Topic shifts,
different speakers, alternatives and quotation apply to the entire history.
"""
from difflib import SequenceMatcher
import re
from phonetic13 import clean
from recovery17 import changed_region
import distance19 as far,refer19 as near

HARD=re.compile(r'名称|原话|代称|缩略|简称|昵称|别称|短名|标注|本名|假名|绰号|别名|缩写|短写|简写|'
                r'打个比方|更正|刚才说|另[一有]|其他|口误|故意|错别字|不要改|保留|照[录抄念写读]|逐字|'
                r'换话题|换个|两个|两种|不是同|相同|不一样|各自|改用|取消|前者|后者|旧[版款]|[甲乙丙]方|'
                r'谁说|他说|她说|那个人说|另一位|对方说|发给|寄给|交给|签约|下单|编号|手机号|账号|电话号|'
                r'报价|余额|发票|银行卡|密码|口令|验证码|金额|转账|剂量|药量|服药|疾病|处方|合同|授权|'
                r'我选|[第最][一二两三四五六七八九十][处份级版套项种款]|地址|门牌|外号|原名|投票|之前的|'
                r'[《》【】“”<>:：@"\t]|先生|女士|老师|经理|组长|他们叫|名字|人名|公司名|单位名')
PAUSE=re.compile(r'(?:还得|还要|要不|需要|可以|麻烦|请你|请|你|咱们|大家|我们|你们)?'
                 r'(?:稍微|稍稍|先在[一-鿿]{1,4}|耐心|原地|在[一-鿿]{1,5}再)(?:再|先)?(?:等一等|等一下|等等)(?:吧|啊|哦)?')
CLAUSE=re.compile('[一-鿿]{4,58}')
HAN=re.compile('[一-鿿]+')
UNSAFE=re.compile(r'[不没无勿莫别非未否他她您你我咱谁它几任何请再仅只最钱款号岁年月日]|'
                  r'[零两一二三四五六七八九十百千万亿]|必须|退款|购买|申请|允许|禁止|应该|需要|付款|执行|'
                  r'取消|气温|费用|优先|药|价格|改成|改为|明确|改口|假如|涉及')
ORDER=re.compile(r'第一|第二|两种|两个|同名|条件|对照|对比|不是|不同|改过|假设|选项|并非|写错|说错|我想换|另[个款一]|'
                 r'如果|假如|万一|旧的|新的|没用|不用|上次|原来|之前|曾经|暂定|原先|可能|本来|打算改|草案|临时叫|也叫')
VETO=('keepProperName','keepTerm','keepRecord','keepSpoken','keepScope','keepContrast',
      'keepIdentity','keepRevisionPause','keepRelation','keepLexical','keepShort','verbatim')


def waiting(prior):
    """Remove a free-standing request to wait only while testing the veto.

    An actual retraction, e.g. '等一下，换个...', stays a veto. Do not mask
    anything that could contain a topic, an argument, or its replacement.
    """
    return ''.join(' ' if PAUSE.fullmatch(s) else s for s in re.split(r'([，,。；;！？\n])',prior))


def common(prior,text):
    """At least three ordered content characters within a compact mention."""
    grams={text[j:j+2] for j in range(len(text)-1)
           if not set(text[j:j+2])<=near.COMMON and HAN.fullmatch(text[j:j+2])}
    if not grams:return
    for m in far.DELIMITER.finditer(prior):
        clause=m[0].strip()
        if not (CLAUSE.fullmatch(clause) and any(a in clause for a in grams)):continue
        if ' ' in clause:continue
        matches=SequenceMatcher(None,clause,text,autojunk=False).get_matching_blocks()[:-1]
        score=0
        for j,(a,b,width)in enumerate(matches):
            if width>=3 and len(set(clause[a:a+width])-near.COMMON)>=2:score=max(score,width)
            for c,d,n in matches[j+1:]:
                if c-a-width>8 or d-b-width>2:break
                if width+n<3 or (width==1 and n==1):continue
                if len(set(clause[a:a+width]+clause[c:c+n])-near.COMMON)>=2:
                    score=max(score,width+n)
        if score>=3:yield clause,m.end(),score


def single_edit(editor,prior,text,y):
    x,v=clean(text),clean(y)
    if len(x)==len(v) and x==v:return
    a,b,c=changed_region(x,v)
    if not (0<=a<=b<=len(x) and 0<=a<c<=len(v)):return
    part=v[a:c]
    if (not HAN.fullmatch(part) or UNSAFE.search(part) or
            not (a==b and 2<=len(part)<=8 or 1<=b-a==c-a<=2)):return
    if a!=b:
        if UNSAFE.search(x[a:b]):return
        if any(editor.index.distance(left,right)!=0 for left,right in zip(x[a:b],part)):return
    # A unique, two-sided anchor, not an incidentally similar prefix.
    # Use the longest one even if a shorter generic word occurs often.
    for size in range(11,2,-1):
        for n in range(1,size):
            width=size-n
            if n>a or b+width>len(x):continue
            left=x[a-n:a];right=x[b:b+width]
            if not HAN.fullmatch(left+right) or left==right or len(set(left+right)-near.COMMON)<2:continue
            term=left+part+right
            if len(term)<5 or term not in prior:continue
            short=x[a-n:b+width]
            if (term not in v or x.count(short)!=1 or term in x or short in prior
                    or prior.count(term)!=1 or UNSAFE.search(term)):return
            forms=set(re.findall(re.escape(left)+r'[一-鿿]{0,8}?'+re.escape(right),prior))
            if forms!={term}:return
            if a==b and editor.index.words.get(short,0)>=5:return
            return a,b,c,term,short


def protect(text,value,prior,trace):
    """A new recording cannot change the spelling of a stable repeated noun."""
    if text==value:return False
    x,y=clean(text),clean(value)
    if x==y:return False
    i,j,k=changed_region(x,y)
    if not (0<=i<=j<=len(x) and k<=len(y)):return False
    if (trace.get('textRestored') and i==j and k-i==1 and not trace.get('referenceCopy')
        and not trace.get('contextCopy') and not trace.get('acousticText')):
        if y[max(i-2,0):k+2] not in prior:return True
    if i==j:return False
    for left in range(max(0,j-11),i+1):
        s=x[left:max(left+5,j+1)]
        if len(s)>=5 and s in prior and s not in y:return True
    return False




def echoes(index,prior,text):
    """Index a short word by one unchanged character and one matching syllable.

    This only selects a source clause. The proposed spelling, masked
    margins on *both* mentions and the original meaning are checked later.
    """
    seen={}
    for m in re.finditer(r'[一-鿿]{2,}',text):
        for a in range(m.start(),m.end()-1):
            w=text[a:a+2]
            if set(w)<=near.COMMON or UNSAFE.search(w):continue
            key=index.read(w)
            if not all(key):continue
            seen.setdefault(key,set()).add(w)
    if not seen:return
    for m in far.DELIMITER.finditer(prior):
        clause=m[0].strip()
        if not CLAUSE.fullmatch(clause):continue
        for a in range(len(clause)-1):
            w=clause[a:a+2]
            pairs=seen.get(index.read(w))
            if (not pairs or w in pairs or w in text or set(w)<=near.COMMON
                    or UNSAFE.search(w)):continue
            if any(w[k]==t[k] and w[k]not in near.COMMON and t not in prior
                   for k in (0,1) for t in pairs):
                yield clause,m.end(),2
                break


def sound(editor,source,prior,text,y,trace):
    """Confirm a misspelling even at the end of a repeated noun phrase.

    In particular, an older phrase cannot vote for itself. Mask each
    disputed character in the earlier mention and in the current utterance
    simultaneously. Require a clear preference in both positions.
    """
    if len(text)!=len(y):return
    import guardrail19 as gr
    a,b,c=changed_region(text,y)
    before=text[a:b]
    after=y[a:c]
    if (not 1<=b-a<=2 or b!=c or not HAN.fullmatch(before+after) or
            editor.index.distance(before,after)!=0 or UNSAFE.search(before+after)
            or gr.NAMES.search(source+text) or near.LITERAL.search(source+text)):return
    candidates=[]
    for m in re.finditer(re.escape(after),source):
        pos=m.start()
        left=right=0
        while left<min(pos,a) and source[pos-left-1]==text[a-left-1]:left+=1
        while m.end()+right<len(source) and c+right<len(text) and source[m.end()+right]==text[c+right]:
            right+=1
        if left+right<1:continue
        candidates.append((pos,left,right))
    if len(candidates)!=1:return
    pos,left,right=candidates[0]
    old=text[a-left:b+right]
    word=y[a-left:c+right]
    if (old in prior or word in text or prior.count(word)!=1 or text.count(old)!=1 or
            not HAN.fullmatch(old+word) or not set(word)-set(after)-near.COMMON or
            re.search('姓|叫|号|名为|负责人|地址|签名|外号|这位|称呼|先生|女士',source[max(0,pos-left-6):pos-left])
            or gr.SITE.search(word) or gr.SITE.search(text[b:b+2]) or
            re.search('[〇零一二三四五六七八九十百千万亿两]',word)):return
    if len(word)==2 and (editor.index.words.get(word,0)<5 or editor.index.words.get(old,0)>0):return
    if len(word)<4 and not (trace.get('referenceSpelling') or trace.get('contextSpelling') or
                           editor.index.words.get(word,0)>=5):return
    if b-a==2 and (not trace.get('pairedHomophone') or left<3):return
    joined=source+'。'+text
    for j,(s,t)in enumerate(zip(before,after,strict=True)):
        if s==t:continue
        if gr.lexical19.frequency(editor,text,a+j)>=4:return
        if editor.index.protected(old,left+j):return
        margins=gr.read_pair(editor,joined,[pos+j,len(source)+1+a+j],t*2,s*2)
        if margins is None or min(margins)<(1.45 if b-a==2 else 4.) or sum(margins)<(5. if b-a==2 else 11.):
            return
    return a,b,c,word,old



def finish_pair(editor,source,end,history,text,value,trace):
    """Complete a compound already partially corrected by the contextual pass.

    A comma in the actual request can connect two mentions of one word.
    Do not replace it with a period before the paired mask tests. Require
    the full model to accept the same first letter, to fix both positions,
    and to leave all the earlier text (including punctuation) byte-exact.
    """
    if (value==text or len(text)!=len(value) or end!=len(history)-1 or
            not history.endswith(('，',',','。')) or not history[:-1].endswith(source)
            or not (trace.get('contextSpelling') or trace.get('semanticEdits'))):return
    a,b,c=changed_region(text,value)
    if b!=a+1 or c!=b or a<3 or b>=len(text):return
    root=text[a-3:a]
    if not HAN.fullmatch(root) or history.count(root)!=1 or text.count(root)!=1:return
    entry=history.index(root)
    term=history[entry:entry+5]
    if (len(term)!=5 or not HAN.fullmatch(term) or term[3]!=value[a] or term[4]==value[b] or
           UNSAFE.search(term+text[a:b+1]) or any(editor.index.distance(u,v)!=0
           for u,v in zip(term[3:],text[a:b+1],strict=True))):return
    if len(history)+len(text)>92:return
    expected=text[:a]+term[3:]+text[b+1:]
    if editor.keep_entity(text,expected):return
    joined,info=editor.analyze(history+text,context='',faithful=True)
    if not (info.get('pairedHomophone') and info.get('semanticEdits')==2 and joined==history+expected):return
    return expected,dict(info,externalContext=1,pairedClause=1,originalSeparator=1)


def review(editor,text,prior,value,trace):
    if not prior or not isinstance(text,str) or not 3<=len(text)<=94:return value,trace
    prior=prior[-far.HISTORY:]
    original=(text,dict(keepHistory=1)) if protect(text,value,prior,trace) else (value,trace)
    if (any(trace.get(k)for k in VETO) or
            any(v for k,v in trace.items()if v and 'fallback'in k.lower()) or
            '\n'in text or HARD.search(prior+text) or near.blocked(text) or
            far.COMPETING.search(prior+text)):return original
    import polish19,guardrail19
    if (polish19.SCOPE_BREAK.search(prior+text) or polish19.LITERAL.search(prior+text)
            or near.blocked(waiting(prior)) or polish19.multiple(text,prior)):return original
    candidates=list(common(prior,text))
    echoes_only=not candidates
    if echoes_only:candidates=list(echoes(editor.index,prior,text))
    if len(candidates)!=1:return original
    source,end,strength=candidates[0]
    if (not 10<=len(source)+len(text)<=92 or ORDER.search(source) or ORDER.search(text)
            or not near.possible(source+'。'+text) or guardrail19.opposed(source,text)):
        return original
    if not echoes_only and original[0]!=text and (v:=finish_pair(editor,source,end,prior,text,value,trace)):
        return v
    # Once both versions express the same correction, keep the existing
    # signed trace. Existing ownership and explicit ordinal selection win.
    if value!=text and (trace.get('binding')or trace.get('ordinal')or
                single_edit(editor,prior,text,value)):return original
    prefix=source+'。'
    together=prefix+text
    # Empty context stops recursion. An accepted spelling in the other
    # direction is never copied back onto a user's history.
    result,info=editor.analyze(together,context='',faithful=True)
    if result==together or not result.startswith(prefix):return original
    answer=result[len(prefix):]
    if len(text)==len(answer):
        support=sound(editor,source,prior,text,answer,info)
        if not support and not echoes_only:
            support=single_edit(editor,prior,text,answer)
    else:
        if echoes_only:return original
        support=single_edit(editor,prior,text,answer)
    if not support:return original
    a,b,c,term,short=support
    if (term not in source or guardrail19.shorthand(editor,text,prior,answer,info) or
            polish19.competing(text,answer,prior) or editor.keep_entity(text,answer)):return original
    if a==b and not (info.get('textRestored') or info.get('referenceCopy') or info.get('contextCopy')):
        return original
    if a!=b and guardrail19.lexical19.stable_reading(editor,text,prior,answer,info):return original
    return answer,dict(info,externalContext=1,pairedClause=1,distantClause=int(len(prior)-end>64))

def passage(editor,text,value,trace):
    """Recover an attested phrase in the last utterance of longer dictation.

    Preserve all existing punctuation in already formatted prose. Limit the
    search to complete trailing sentences. The end of a segment is never
    supplied by the caller as a missing-location hint.
    """
    if (not 95<=len(text)<=480 or clean(text)!=clean(value) or '\r'in text or
            any(v and 'fallback'in k.lower()for k,v in trace.items())):return value,trace
    if text!=value and re.search(r'[。！？!?]',text[:-2]) and text.rstrip().endswith(('。','！','？','!','?')):
        if re.sub('[。，\n]','',value)==re.sub('[。，\n]','',text):
            value,trace=text,dict(trace,keepPunctuation=1)
    if any(trace.get(k)for k in VETO):return value,trace
    import respect19
    if (respect19.EXACT.search(text)or respect19.different(text,'')or
            HARD.search(text) or near.blocked(waiting(text)) or far.COMPETING.search(text)):return value,trace
    pivots=[m.end()for m in re.finditer(r'[。；！？!?]\s*|\n+',text)
            if 4<=len(text)-m.end()<=76 and m.end()>=60]
    proposed={}
    seen=set()
    for offset in reversed(pivots[-3:]):
        prior=text[:offset]
        part=text[offset:]
        if '\n'in part or not part.strip():continue
        matches=list(common(prior,part))
        if not matches:matches=list(echoes(editor.index,prior,part))
        if len(matches)!=1:continue
        phrase,end,q=matches[0]
        if offset-end<42 or phrase in seen or end<offset-far.HISTORY:continue
        seen.add(phrase)
        ans,info=review(editor,part,prior,part,{})
        if ans==part:continue
        if respect19.check(editor,part,prior,(ans,info))[0]!=ans:continue
        proposed[prior+ans]=dict(info,externalContext=0,paragraphContext=1)
    if len(proposed)==1:return next(iter(proposed.items()))
    return value,trace


