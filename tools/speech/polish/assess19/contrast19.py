"""Check relationships across mentions before borrowing any characters."""
import re
import numpy as np

# Different states in the two clauses can identify distinct objects even
# if a long phrase could be expanded from the text. A later offer must not
# undo the same decision. Only visible strings are used by this veto.
CLOSED = re.compile(r'不(?:再|对外|能|可以)?(?:开放|通行|使用|工作|营业|开门|上线|正常)|'
                    r'维修|检修|维护中|修缮|整改|翻修|改造中|未开放|尚未开|关闭|打烊|停(?:业|运|用|工|课|电|产|止服务)|'
                    r'下线|封闭|上锁|歇业|拆迁|撤销|歇息|倒闭|休市|休馆|禁行|无法使用|不能用|已满|没有名额|已售[完罄]|缺货|售罄|坏了|报废')
ACTIVE = re.compile(r'(?:依然|还在|照常|仍然|继续|可以|允许|正常|已经|恢复|今天|仍在|马上|一切|现在)?'
                    r'(?:开门|营业|通行|开馆|开放|开张|运营|工作|上课|开业|服务|通车|启动|上线|在用|使用中|运转|好用|能用|正常|可用|接受预订|有空位|有货|在售|有名额|还有位置|有现货)')
DISTINCTION = re.compile(r'反而|却|照常|相比|一边是|相反|另一边|轮到|两个地方|两件事|两种|一开一关|两处|改去|转去|换去|分别|但[是却]|对面|前者|后者')
BOUNDARY = re.compile('[，,。！?？!；;]')
SPLIT_NAME = re.compile('路|街|号|站|城|区|村|乡|镇|港|县|市|店|院|公司|中心|场|营业厅|楼|花园|公寓|学校|银行|餐厅|大厦|广场|景点|门诊|大桥|集团|公园|基地|厂|馆|车间|机场|服务点|商场|酒店|市场|校区|校门|工作室|小区|园区|园')
VETO = re.compile(r'温度|容量|种类|口味|商标|另|每[周种家]|\d|[零二三四五六七八九十百千万两]'
                  r'|发给|分别|区别|款式|型号|牌子|名字|一个是|很多|学校|单位|地址|路线|灯|'
                  r'灯光|营业|门牌|买错|弄错|原来|不同|其他|有什么不一样|用错|分类|省略|漏掉|补上|缩写|翻译|店名|叫做|我听说|保留')
# These are complete standalone heads, not evidence of a broken compound.
COMMON = re.compile(r'[车船站课市机箱桌纸席人点厂包盒瓶鞋床课药片剂台室部队组头线院所区杯垫书册表图单馆会灯椅器具服裙柜门壶厂店馆]')


# A following legal or occupational designator binds the preceding
# characters to a proper name. This applies equally to a prior turn.
DESIGNATOR=re.compile(r'(?:股份|有限责任|责任有限|有限|控股|分|总|科技|实业|投资|产业|文化|商业|服务|贸易|咨询|国际|物流|工程|设计|数据|商贸|技术|网络|信息){0,3}'
                      r'(?:公司|集团|商行|事务所|研究所|营业部|办事处|营业厅|基金会|办事点|合作社|工作室|分社|'
                      r'有限公司|分校|协会|委员会|幼儿园|学校|大学|学院|医院|银行|超市|厂家|出版社|酒店|宾馆|队员|'
                      r'先生|小姐|女士|老师|主任|教授|经理|律师|代表|医生|大夫|师傅|姓氏|品牌|牌子)')


def identity(text,begin,end):
    """Reject edits that touch a name, including the preceding part of a compound."""
    if not isinstance(text,str) or type(begin)!=int or type(end)!=int or not 0<=begin<=end<=len(text):
        return True
    before,after=text[max(0,begin-8):begin],text[end:end+16]
    return bool(DESIGNATOR.match(after) or DESIGNATOR.search(text[begin:end])
                or re.search(r'(?:名叫|名字是|叫做|叫作|姓名|公司名|本名|署名|简称为|原名|姓|品牌名)$',before)
                or re.match(r'(?:这|那)(?:家|个|位)(?:公司|集团|单位|机构|品牌|人|老师|大夫)',after))


def suggestion(text,proposed):
    if not proposed:return
    if not isinstance(text,str) or not isinstance(proposed,dict):return
    s=proposed.get('shorter')
    at=proposed.get('location')
    if not isinstance(s,str) or not s or type(at)!=int or not 0<=at<=len(text)*2:return
    # Desktop offsets count UTF-16 units. Never split a surrogate pair.
    try:
        pos=len(text.encode('utf-16-le')[:at*2].decode('utf-16-le'))
    except UnicodeError:
        return
    if text[pos:pos+len(s)]!=s:return
    if not identity(text,pos,pos+len(s)):
        return proposed


def touched(text,value):
    if text==value or not DESIGNATOR.search(text):return False
    # An inserted word can leave only one or two syllables of the original
    # name on its right. Refuse a splice inside that same nominal phrase.
    from difflib import SequenceMatcher
    for op,a,b,_,_ in SequenceMatcher(None,text,value,autojunk=False).get_opcodes():
        if op=='equal':continue
        if identity(text,a,b):return True
        if any(DESIGNATOR.match(text,b+n) and re.fullmatch('[一-鿿]{1,5}',text[b:b+n])
               for n in range(1,min(6,len(text)-b))):
            return True
    return False


def distinct(text,history=''):
    if not isinstance(text,str) or not isinstance(history,str):
        return False
    if not history and not BOUNDARY.search(text[:-1]):
        return False
    t=(history[-120:]+'。'+text[:320]) if history else text[:320]
    if not CLOSED.search(t) or not ACTIVE.search(t):
        return False
    pieces=[x for x in BOUNDARY.split(t) if len(x)>=4]
    for i,left in enumerate(pieces[:-1]):
        for right in pieces[i+1:i+3]:
            if not ((CLOSED.search(left) and ACTIVE.search(right))
                    or (CLOSED.search(right) and ACTIVE.search(left))):
                continue
            if DISTINCTION.search(left+right) or SPLIT_NAME.search(left) or SPLIT_NAME.search(right):
                return True
    return False


def residual(editor,parts):
    """A broken final syllable, not two well-formed short expressions.

    The context head proposes both offsets. Then remove the whole donor
    clause before scoring the junction and continuation of the second one.
    """
    import linkednames19 as old
    import anchors19
    seq,src,dst,shift=parts
    dest=dst[0]
    if (not 6<=len(dest)<=25 or len(seq)>65 or not 5<=len(src[0])<=25 or
            not getattr(editor,'heads',None) or 'context' not in editor.heads.text
            or dest[:3] not in src[0] or VETO.search(seq) or old.possible_name(seq) or
            SPLIT_NAME.search(seq) or re.search(r'人名|照片|词语|[第一]个字|好像|可能|讲的是|读[成作]|哪种|是否|同时|只有',seq)):
        return
    plans=old.refer19.proposals(seq,editor.score('context',seq),editor.index,shift)
    if not plans:
        return
    p=plans[0]
    if (p.mode!=1 or p.confidence<.98 or p.boundary<-.03 or not np.isfinite([p.confidence,p.boundary,p.score]).all()
            or any(q.score>p.score-2. and (q.donor,q.recipient,q.removed)!=(p.donor,p.recipient,p.removed) for q in plans[1:])):
        return
    a,d=p.donor
    b,c=p.removed
    i,j=p.recipient
    if not (src.start()<=a<b<c<d==src.end() and i==dst.start()<j<dst.end() and d-c==1
            and 2<=c-b<=5 and 3<=b-a<=5 and 3<=dst.end()-j<=14 and (a>=shift or d<=shift)):
        return
    prefix=seq[a:b]
    full,short,missing,last,end=seq[a:d],seq[i:j],seq[b:c],seq[c],seq[j:dst.end()]
    if (prefix+last!=short or len(set(short))<4 or seq.count(short)!=1 or seq.count(prefix)!=2
            or seq.count(missing)!=1 or seq.count(full)!=1 or len(set(full))<len(full)-1
            or any(pattern.search(full) for pattern in (old.UNSAFE,old.CHATTER,old.refer19.RISK,anchors19.STOP))
            or not old.WORD.fullmatch(full) or old.graph.opposed(src[0],dest) or anchors19.SENSITIVE.search(end)
            or old.graph.joined(editor.index,short,len(prefix)) or editor.index.words.get(short)
            or editor.index.words.get(prefix,0)>5 or re.search('的|了|来|用|买|或|和|与|叫|按|要|去|从|向|吃|做|给|到|写|这是|[我你他她]们?',full)
            or re.search('(?:以前|当时|不[要是]|先|准备|再来|已经|别|相同|另外|换|那[是个边]|一个人|其中|[他她你我]|的话)',end)):
        return
    scores=old.graph.local_score(editor,dest,len(prefix),missing)
    if not scores or not np.isfinite(scores).all() or max(scores[:2])>-7.:
        return
    gain=old.masked.gain(scores)
    if min(scores[2]-scores[0],scores[3]-scores[1])<2.3:
        return
    strong=(gain>15 and min(scores[2:])>-1.0)
    # A common suffix alone can be a shortened form. Require a second
    # independent margin from the continuation and a very strong boundary.
    if not (strong and not COMMON.fullmatch(last)) and not (
            p.confidence>.9995 and gain>=8 and editor.index.words.get(prefix,0)==0):
        return
    net=editor.semantic.load()
    old_end=anchors19.suffix_scores(net,short,end)
    full_end=anchors19.suffix_scores(net,full,end)
    if not old_end or not full_end:
        return
    diff=np.subtract(full_end,old_end)
    if (not np.isfinite(diff).all() or min(diff)<-.60 or sum(diff)<1. or max(diff)<.52):
        return
    if COMMON.fullmatch(last) or not strong:
        if sum(diff)<2.25 or max(diff)<1.35 or p.confidence<.9995:
            return
    return i-shift,short,full


def guard(editor,text,history,terms,result):
    value,trace=result
    if not isinstance(text,str) or not isinstance(history,str) or any(v and 'fallback' in k.lower() for k,v in trace.items()):
        return result
    if (value!=text and any(trace.get(k) for k in ("referenceCopy","externalContext","textMulti","textRestored"))
            and touched(text,value)):
        return text,dict(keepProperName=1)
    if distinct(text,history):
        return result if value==text else (text,dict(keepDistinct=1))
    if text!=value or terms or not 7<=len(text)<=70 or len(history)>70:
        return result
    import linkednames19 as old
    if (not hasattr(editor,'index') or any(trace.get(k) for k in (*old.FENCE,'keepDistinct','keepIdentity','keepRelation'))
            or old.independent(text,history)):
        return result
    parts=old.context(text,history,terms)
    patch=parts and residual(editor,parts)
    if not patch:
        return result
    i,short,full=patch
    if i<0 or text[i:i+len(short)]!=short or identity(text,i,i+len(short)):
        return result
    out=text[:i]+full+text[i+len(short):]
    if old.relations19.veto(text,out,history):
        return result
    return old.respect19.check(editor,text,history,(out,dict(textRestored=1,textMulti=1,maskedSupport=1,
        referenceCopy=1,externalContext=int(bool(history)),textCharacters=len(full)-len(short),contextMethod='residual')))

