"""Find a broken compound in a short turn after an intervening topic.

Search index entries are the two flanks of a possible insertion. Discard
competing hits even if one is more probable. Scores for the repaired join
are measured without the earlier phrase to avoid rewarding repetition.
"""
import re
import carry19 as carry
import guardrail19 as guard
import distance19
import relations19
import refer19
import respect19

CLAUSE=re.compile(r'(?<![一-鿿])[一-鿿]{3,56}(?![一-鿿])')
LIMIT=re.compile(r'听写|默写|例句|别动|别改|不要改|不许改|简称|刻意|故意|代称|简略|简短|先前|上面|以前|上一个|老款|'
                 r'旧版|对比|两个|比一比|比比|两份|两处|两位|另一|第二|第一种|前一|后一|先别|以外|省略|只说|也叫|'
                 r'口令|收货|密钥|手机号|不要|改了主意|改口|笔名|原稿|学号|线路图|拼写|人名|品牌|'
                 r'听错|我说错|名片|写错|说成|错别字|我的意思是|取消|别的|一个叫|假设|算了|另外|不同|名为|'
                 r'遇到|换了|借款|付款|收费|支付|转去|收款|开票|执行|药物|医嘱|门诊|授权|转发|'
                 r'发给|交给|抄送|寄给|剪掉|原样|原字|照着|不需要|不相关|互相|非同|分别|各自|[\n\r@\dA-Za-z]')
STATE=re.compile(r'已[有经]|没[有到]|原本|依旧|照旧|关门|取消|旧的|新的|反对|未定|没定|改动|反悔|而非|而是')
RISK=re.compile(r'怎么|我|未|不|他|她|用来|请你|确认|应该|变成|必须|提前|无需|首选|更换|从前|保持|增加|'
                r'付费|寄送|小区|称呼|单位名称|别名|有个|[零一二两三四五六七八九十百千万亿否没别莫非还你吗谁哪呢那里该所但将对]')
CONFLICT=re.compile('即使|仅仅|题目|不是|要的是|说的是|记的是|写的是|只要|假如|字面|有人说|你说|我说|她说|他说|另有|名称|原有|'
                    '甲方|乙方|那位|也要|别名|号码|身份证|签名|写作|价格|账号|报错|口误|订阅|药|退款|疾病|风险')
STOP=('keepRecord','keepProperName','keepIdentity','keepContrast','keepTerm','keepLexical','keepSpoken','keepShort',
      'keepScope','keepRelation','keepHistory','keepRevisionPause','verbatim','keepCritical','keepLabel')


def windows(prior,text):
    """Propose 2..8 characters present in the prior utterance only."""
    # Match (left, right) at all sites in the current turn. The run of
    # common characters is not allowed to cross punctuation.
    current={}
    for clause in CLAUSE.finditer(text):
        x=clause[0]
        for j in range(1,len(x)):
            for a,b in ((2,1),(1,2)):
                if j<a or j+b>len(x):continue
                key=x[j-a:j],x[j:j+b]
                if len(set(''.join(key))-refer19.COMMON)<2:continue
                current.setdefault(key,[]).append((clause.start(),x,j))
    if not current:return
    seen=set()
    for match in CLAUSE.finditer(prior):
        src=match[0]
        if len(src)<5:continue
        for n in range(2,min(8,len(src)-3)+1):
            for p in range(1,len(src)-n):
                for a,b in ((1,2),(2,1)):
                    if p<a or p+n+b>len(src):continue
                    key=src[p-a:p],src[p+n:p+n+b]
                    for offset,t,j in current.get(key,()):
                        point=offset+j
                        signature=point,match.start()+p,n
                        if signature in seen:continue
                        seen.add(signature)
                        left,right=a,b
                        while left<min(j,p) and src[p-left-1]==t[j-left-1]:left+=1
                        while p+n+right<len(src) and j+right<len(t) and src[p+n+right]==t[j+right]:right+=1
                        short=t[j-left:j+right]
                        term=src[p-left:p+n+right]
                        if len(term)>15 or short in prior or term in text:continue
                        yield point,src,p,n,t,j,left,right,short,term


def support(editor,src,body,term,short):
    """Both clause orders must give the same source and target spans."""
    for whole in (src+'。'+body,body+'。'+src):
        proposals=refer19.proposals(whole,editor.score('context',whole),editor.index)
        if not proposals:return
        hit=proposals[0]
        if hit.mode!=1 or hit.confidence<.995 or hit.boundary<-.12:return
        if whole[slice(*hit.donor)]!=term or whole[slice(*hit.recipient)]!=short:return
    return True


def cut(editor,body,j,short,term,left,n):
    """The right anchor must finish a known word broken by the deletion."""
    idx=editor.index
    word=term[left:left+n]
    if (not word or idx.words.get(short) or guard.suffix_evidence(idx,short,left) or
            guard.joined(idx,short,left) or guard.joined(idx,term,left+n)<9):return
    if len(short)==3 and left==1 and guard.joined(idx,term,left)<8:return
    for s,i in ((short,left),(body,j)):
        vals=guard.local_score(editor,s,i,word)
        if vals is None:return
        a,b,c,d=vals
        if b>-4 or d-b<3.5 or c+d-a-b<7 or c-a<-.25:return
    return True


def pair(editor,text,prior):
    import polish19
    full=prior+'。'+text
    if (len(prior)>distance19.HISTORY or not (5<=len(prior) and 4<=len(text)<=80) or
            any(r.search(full) for r in (LIMIT,CONFLICT,carry.HARD,distance19.COMPETING,polish19.SCOPE_BREAK,
                polish19.LITERAL,refer19.SPEAKER,refer19.LITERAL,respect19.EXACT,relations19.LABEL)) or
            refer19.blocked(carry.waiting(prior)) or refer19.blocked(text) or polish19.multiple(text,prior)
            or relations19.distinction(text,prior) or respect19.different(text,prior)):return
    found=list(windows(prior,text))
    if len(found)!=1:return
    point,src,p,n,t,j,l,r,short,term=found[0]
    # An unchanged lexical prefix (无障碍、无人机 etc.) does not
    # constitute insertion of a negation. The risk test still applies
    # to every copied character and to the rest of the phrase.
    safe_prefix=short[:l].startswith(('无障碍','无纸化','无线电','无人机','无损','无线网'))
    inspected=term[1:] if safe_prefix else term
    if (len(src)+len(text)>92 or text.count(short)!=1 or prior.count(term)!=1 or
            guard.DELICATE.search(inspected) or RISK.search(term) or guard.SITE.search(term) or
            guard.NAMES.search(src+'。'+t) or guard.opposed(src,t) or relations19.OPPOSITION.search(src+t)
            or STATE.search(src) and STATE.search(t)):return
    if not cut(editor,t,j,short,term,l,n) or not support(editor,src,text,term,short):return
    expected=text[:point]+src[p:p+n]+text[point:]
    prefix=src+'。'
    out,info=editor.analyze(prefix+text,context='',faithful=True)
    if (out!=prefix+expected or not (info.get('referenceCopy') or info.get('contextCopy'))
            or guard.shorthand(editor,text,prior,expected,info)
            or polish19.competing(text,expected,prior)):return
    return expected,dict(info,externalContext=1,brokenCompound=1,maskedSupport=1,pairedClause=1)


def review(editor,text,prior,result):
    value,trace=result
    if (value!=text or not isinstance(text,str) or len(text)>480 or any(trace.get(k) for k in STOP)
            or any(v and 'fallback'in k.lower()for k,v in trace.items())
            or 'context' not in editor.heads.text):return result
    if prior:return pair(editor,text,prior) or result
    if len(text)<=94:return result
    # Only a trailing complete turn can use a preceding document as history.
    cuts=[m.end()for m in re.finditer(r'[。；！？!?]\s*',text) if 4<=len(text)-m.end()<=80 and m.end()>=60]
    if not cuts:return result
    offset=cuts[-1]
    candidate=pair(editor,text[offset:],text[:offset])
    if not candidate:return result
    y,stats=candidate
    return text[:offset]+y,dict(stats,paragraphContext=1,externalContext=0)


