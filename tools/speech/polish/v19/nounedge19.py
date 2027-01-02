"""Recheck a repeated common noun after a long interruption.

Require at least two unchanged literal neighbours in the phrase, a
single homophone substitution and an independent high-margin masked
decision in *each* utterance. The source and the entire history stay
immutable. Never change a name based on popularity alone.
"""
import re
from collections import defaultdict
import echoform19 as inner,guardrail19 as gr,lexical19 as lex,refer19 as near
import carry19,distance19,relations19,respect19,reported19

RECORD=re.compile(
    r'(?:不[要许用准能必]|禁止|不允许|请勿|别|不能|无需|不做)(?:自动|再|擅自|帮我|自行|替我|继续|进行|给我|擅自进行)?'
    r'(?:纠[正错]|修正|修订|润色|改字|替换|改写|改动|修改|补全|整理|补字|更正)|'
    r'广告[语词]|宣传[语词]|商标|品牌名|台词|旁白|念诗|诗词|诗句|诗歌|歌词|异体字|繁体字|错字|注音|字面|对白|写下|原稿|原句|录入原文|'
    r'照[读念]|这[一两二三四五六七八九几个]{1,3}字|按[我他她]写|原样输出|同音[词字]|谐音|故意写|外号|笔名|照[填抄]|网名|'
    r'照着写|校对题|听写|默写|模仿|引用|绰号|读一遍|拼读|逐字|不动原文|纯记录|转述')
PLACE=re.compile(r'(?:幼儿园|职校|中学|小学|学院|大学|图书馆|文化馆|美术馆|博物馆|旅[社店馆]|工作室|俱乐部|会议室|出版社|剧场|餐厅|大酒店|研究所|车站|宾馆|医院|体育馆|球场|商店|店铺|茶楼|咖啡[馆店]|公园|会所|大厦|路口|路段|集合点|书店)')
SENSITIVE=re.compile(r'[小老阿][一-鿿]{1,2}(?:华|花|梅|萍|兰|阳|洋|清|青|云|雨|平|慧|会|勇|泳|文|君|军|龙|宇|羽|玉|英|莹|红|虹|琪|齐|敏|宁|楠|芳|香)$')


REFERENT=re.compile(
    r'(?:他|她|它|我们|他们|这位|那位)(?:就|都|也|还|只|还都|都只)?(?:叫[做作]?|姓|名叫|命名为)|'
    r'第[一二三四五六七八九十0-9]+[家间名位][叫是]|招牌|口令|门牌|名牌|公司名|网名|代号|作废|'
    r'新名称|名称(?:为|[叫是]|写)|(?:上[面头边]?|旁边|下面|纸上|原来|照片里)写(?:着|了|成|的)|'
    r'不[要能]动|原句|别[动改]|叫作|写的是|保留写法|署名|名字是|[《》「」“”【】]')
LAND=re.compile(r'[城湾区里站庄街县苑省市镇路桥巷院村岛山园府郡港馆][，。！；？!?,]|[城湾区站庄街县苑省市镇路桥巷院村岛山园府郡港馆](?:也|绕|旁边|门口|怎么走|附近)|(?:景区|古镇|小区|景点|公园|大厦|机场|广场)')
PERSONAL=re.compile(r'(?:照片|附近|边上|绕[过到]|[你我他她]喜欢|他家|那家|两边|两种|两个|几个|还想|我以为|有点像|他选|我选)')
ENERGY=re.compile(r'燃[气汽]|天然[气汽]|气罐|煤[汽气]|石油|油库|气站|加油站|化工|处方|用药')
COLOUR=re.compile(r'[黑白红蓝绿橙紫黄青金银花色][一-鿿]{0,2}[兰蓝绿橙紫红青白黄黑华花玉]$')


def protect_spelling(editor,text,prior,value):
    if len(text)!=len(value) or text==value:return False
    if len(text)+len(prior)<95:return False
    if REFERENT.search(text) or REFERENT.search(prior[-distance19.HISTORY:]):return True
    for k,(a,b)in enumerate(zip(text,value)):
        if a==b or not near.HAN.fullmatch(a+b):continue
        lo=max(0,k-10)
        right=k+10
        old=text[lo:right]
        new=value[lo:right]
        if (LAND.search(text[k:k+5]) or LAND.search(value[k:k+5])
                or ENERGY.search(old) or ENERGY.search(new)):return True
        # Without a read-only turn boundary, do not use a subsequent
        # distant spelling to replace the first mention in a paragraph.
        if not prior and any(value[u:u+3]in text[k+52:]and near.HAN.fullmatch(value[u:u+3])
                             for u in range(max(0,k-2),k+1)):return True
        if not editor or editor.index.distance(a,b)!=0:continue
        # A different word in the short clause is not proof of an error.
        if lex.frequency(editor,text,k)>=5 and lex.frequency(editor,value,k)>=5:
            # A known noun in both readings needs two-sided support:
            # three unchanged letters spanning the disputed glyph,
            # including a two-character right anchor, and strong local evidence.
            context=prior[-distance19.HISTORY:]+'。'+text[:max(0,k-12)]
            if (k<1 or len(text)<k+3 or not near.HAN.fullmatch(value[k-1:k+3])
                    or context.count(value[k-1:k+3])!=1):return True
            margin=gr.read_pair(editor,old,[k-lo],b,a)
            if margin is None or min(margin)<6.5:return True
        if PERSONAL.search(old):
            if re.search('喜欢的是|照片里|绕过|绕到',old):return True
            for s in (text,value):
                tail=s[max(0,k-3):k+1]
                if COLOUR.search(tail) or re.search(r'[小老阿][一-鿿]{1,2}$',tail):return True
                if re.search('[一-鿿]{2}[华慧婷芳香兰蓝玉梅清平君虹丽]$',tail):return True
    return False


def literal(text,prior):
    return bool(RECORD.search(text) or RECORD.search(prior[-distance19.HISTORY:]))


def prevent(text,prior,value,editor=None):
    """An unambiguous spelling request and a potentially named venue override copying."""
    if value==text:return False
    if literal(text,prior) or protect_spelling(editor,text,prior,value):return True
    if len(value)!=len(text) or len(text)+len(prior)<95:return False
    for k,(old,new) in enumerate(zip(text,value)):
        if old==new:continue
        if (PLACE.search(text[k+1:k+9]) or
                SENSITIVE.search(text[max(0,k-3):k+1]) or SENSITIVE.search(value[max(0,k-3):k+1])):
            return True
    return False


BOUNDARY=re.compile(
    r'纠正|新话题|前文|短称|省略|两[次名段版篇]|说法|发音|写法|同音|同名|读音|校名|昵称|品牌|名片|外号|重名|名字|'
    r'路名|门牌|住址|邮编|合同|姓|名叫|人名|落款|署名|招牌|号牌|村名|地名|对照|原样|标点|改了名字|替换|'
    r'名词|专有名|两个词|题目|标题|项目名|联系方式|名为|叫作|绰号|不同|依然是|说反|换成|作废|照着|网名|'
    r'甲方|乙方|其中一个|另一个|回答|照念|要保留|这是我说的|笔名|字样|诗句|地铁|楼盘|花园|站台|路牌|'
    r'领导|老板|爷爷|奶奶|组长|院长|李总|主任|药物|服药|用药|吃药|处方|付款|赔偿|催款|借款|汇款|通行证|'
    r'车牌|邮寄|客户|订单|姓名|行政区|国道|名录|验证码|卡号|密码|解锁|加密|税款|支出|快递|法务|发件|签名|'
    r'授权|网址|地址|全称|报名|转交|引用|表演|练习朗读|重音|误读|逐字|别动|按原文|别纠|保真|精确到|人家|'
    r'上面那|哪里人|单位名|称为|店名|外语|写[了成作的是]|读[成作的]|念[成作的]|改[成作的]|不对|上一个|下一个|'
    r'邮箱|抄送|指令|条例|侵权|事故|证件|这个牌子|别拿错|是两个|他[说叫写]|她[说叫写]|舞台名|另有|'
    r'[《》「」“”：:【】#@\[\]￥%/\\<>\t\r\nA-Za-z0-9]')
NOUN=re.compile(r'师傅|同事|同学|先生|员工|朋友|去过|著名|负责人|拨给|送给|送去|地段|住址|老师|收货|联系人|书记|演员|律师|助理|某某|学号|'
                r'讲的是|反过来|报错|公司|经理|家里人|刚认识|一位|小朋友|号码|街名|景点|小镇|公馆|站长|作家|作者|主角|诗人|一家|小区|大学|学校|学院|小学|中学|'
                r'路上|路名|村口|东门|西门|广告牌|过敏|症状|危险|报表|金额|导师|一词|反过来|名字|前面这个|是另|第一家|第二家|称呼|标签')
SUFFIX=re.compile(r'^(?:路|街|巷|镇|园|院|厂|公司|集团|山庄|商场|酒店|饭店|车站|村|省|国|市|郡|站|号|县|校|楼|桥|厅|广场|小区|中心|宾馆|苑|药|老师|先生|朋友|同学|同事|师傅|医生|女士|总|经理|主任|教授)')
PERSON=re.compile(r'(?:叫|名为|喊|联系|转告|告知|问问|打给|我找|见到|碰到|见了|同学|小|阿|老|姓|指的是|去|给|找|说|写|读|这位|请|认为|喜欢|问|称为|对比|这里是|地址是|地名|寄到|寄给|一家|一个人|此人|跟着|告诉|见过|署名|是我|店名|主角|外号)$')
NO_END=re.compile(r'[区号镇苑楼村场市省路街巷站港山河湾湖院桥岛厂厅团堂庄店馆府牌台卫门关网园校长老生员氏姓地城宫寺国军里局行队长师省林州客家室]$')
TALK=re.compile(r'时候|可能|已经|就是|第一次|今天|那个|这个|听到|开始|我们|需要|这种|现在|还有|所以|怎么|一段|时间|东西|的话|真的|可以|应该|明天|感觉|是不是|准备|已经|一些|问题|其实|有人|每天|最近|似乎|不是|没有|第一个|但是|建议|还有|多少|非常|然后|小朋友|认为')


def matches(idx,prior,text):
    # Use literal 2-grams to avoid quadratic phonetic comparison.
    table=defaultdict(list)
    for side,part in enumerate((prior,text)):
        for m in inner.BREAK.finditer(part):
            w=m[0]
            for i in range(len(w)-1):
                key=w[i:i+2]
                if len(set(key)-near.COMMON)<1 or key[0]==key[1]:continue
                table[key].append((side,m.start(),w,i))
    # Index medial disagreements separately to include 3-character nouns.
    seen=set()
    for a,b,i,j,l,r,q,external in inner.phrases(idx,prior,text):
        if prior and not external:continue
        if not 2<=l+r<=10:continue
        # Repeated occurrences of the same donor are rejected below.
        p=(prior or text).find(a)
        if p<0:continue
        if (p+i,q) in seen:continue
        seen.add((p+i,q))
        yield a,b,i,j,l,r,q,p+i
    for key,pairs in table.items():
        if len(pairs)!=2:continue
        (s,p,a,i),(t,q,b,j)=pairs
        if not t or (prior and s) or (not prior and p==q):continue
        for h in (-1,2):
            k=i+h
            v=j+h
            if not(0<=k<len(a) and 0<=v<len(b)) or a[k]==b[v]:continue
            if a[k]in inner.GRAMMAR or b[v]in inner.GRAMMAR:continue
            if idx.distance(a[k],b[v])!=0:continue
            left=right=0
            while left<min(k,v) and a[k-left-1]==b[v-left-1]:left+=1
            while k+right+1<len(a) and v+right+1<len(b) and a[k+right+1]==b[v+right+1]:right+=1
            if min(left,right)>0:continue
            if not 2<=left+right<=10:continue
            if (p+k,q+v)in seen:continue
            seen.add((p+k,q+v))
            yield a,b,k,v,left,right,q+v,p+k


def evidence(editor,a,b,i,j,l,r):
    old=b[j-l:j+1+r];word=a[i-l:i+1+r]
    if len(a)+len(b)>91 or len(word)<3:return
    # A common fixed prefix can contain a numeral. The disputed glyph
    # itself can never be a numeral, classifier or polarity word.
    if re.search('[零一二三四五六七八九十百千万亿〇两]',a[i]+b[j]):return
    if re.search('[零一二三四五六七八九十百千万亿〇两]{2,}',word+old):return
    if (gr.DELICATE.search(re.sub('[零一二三四五六七八九十百千万亿〇两]','',word+old)) or NO_END.search(word) or NO_END.search(old)
            or inner.ADDRESS.search(word) or gr.SITE.search(word) or gr.SITE.search(old)
            or TALK.search(old) or TALK.search(word) or not near.HAN.fullmatch(old+word)
            or len(set(word)-near.COMMON)<2 or editor.index.read(word)!=editor.index.read(old)):return
    for x,pos in ((a,i),(b,j)):
        if (PERSON.search(x[:pos-l]) or SUFFIX.match(x[pos+1+r:]) or PLACE.match(x[pos+1+r:]) or NOUN.search(x)
                or gr.NAMES.search(x) or gr.NEUTRAL.search(duration(x))):return
    if (lex.frequency(editor,b,j)>0 or editor.index.words.get(old,0)>0
            or gr.opposed(a,b) or relations19.OPPOSITION.search(a+b)):return
    protected=editor.index.protected(old,l)
    if not lex.frequency(editor,a,i) and len(word)<4:return
    joint=a+'。'+b
    top=near.proposals(joint,editor.score('context',joint),editor.index)
    if not top:return
    hit=top[0]
    k=len(a)+1+j
    if hit.mode!=2 or hit.confidence<.986 or hit.boundary<-.12:return
    if hit.donor!=(i-l,i+1+r) or hit.recipient!=(k-l,k+1+r) or hit.removed!=(i,i+1):return
    if any(v.score>hit.score-2.0 and (v.removed!=hit.removed or v.donor!=hit.donor or v.recipient!=hit.recipient)for v in top[1:]):return
    strict=protected or hit.confidence<.995
    for u,at,level in ((joint,[i,k],9. if strict else 7.5),
                          (b+'。'+a,[j,len(b)+1+i],9. if strict else 6.),
                          (word,[l],7.5 if strict else 6.),(a,[i],7. if strict else 5.),(b,[j],7. if strict else 5.)):
        values=gr.read_pair(editor,u,at,a[i]*len(at),b[j]*len(at))
        if values is None or min(values)<level:return
    if strict:
        # Retain an observed spelling unless the local model without any
        # prior or cross-sentence copy also edits exactly that one character.
        v,m=editor._propose(b+"。",context='',faithful=True)
        if v!=b[:j]+a[i]+b[j+1:]+'。' or any(z for k,z in m.items()if 'fallback'in k.lower()):return
    return hit


def duration(x):
    return re.sub(r'只用(?=(?:半|一|两|三|几)[天月年周时分小])','',x)


def replay(editor,text,prior,result):
    """Only the last clause may be rechecked after a punctuation veto.

    A request like '是不是' can stop punctuation editing in a whole
    paragraph. Keep that decision. Recover a single noun spelling only
    when read-only history agrees with the compact, paired model. Never
    move the pause or reinterpret any measured value.
    """
    value,info=result
    if (prior or text!=value or not 95<=len(text)<=450 or 'context' not in editor.heads.text
            or not any(info.get(k)for k in ('keepContrast','keepRevisionPause','keepSpoken'))
            or any(info.get(k)for k in ('verbatim','keepIdentity','keepScope','keepEntity','keepLexical','keepRecord'))
            or any(v and 'fallback'in k.lower()for k,v in info.items())):return result
    import polish19 as core
    normal=carry19.waiting(re.sub('是不是|能不能|好不好|有没有','',text))
    if (literal(text,'') or REFERENT.search(text) or core.REVISION_PAUSE.search(normal)
            or any(x.search(text)for x in (carry19.HARD,near.LITERAL,near.SPEAKER,distance19.COMPETING,
                                         core.SCOPE_BREAK,core.LITERAL,near.PAIR,respect19.EXACT))
            or near.blocked(normal) or reported19.retain(text)):return result
    cuts=[m.end()for m in re.finditer(r'[。；！？!?]\s*',text)
          if 5<=len(text)-m.end()<=55 and 52<=m.end()<=distance19.HISTORY]
    if not cuts:return result
    k=cuts[-1]
    history,current=text[:k],text[k:]
    found=list(matches(editor.index,history,current))
    if len(found)!=1:return result
    a,b,i,j,l,r,pos,src=found[0]
    if (k-src<52 or len(a)+len(current)>88 or len(core.MEASURES.findall(a+current))>1
            or BOUNDARY.search(a+current) or gr.NAMES.search(a+current) or gr.opposed(a,b)):return result
    word=a[i-l:i+r+1]
    old=b[j-l:j+r+1]
    if (text.count(word)!=1 or text.count(old)!=1 or editor.index.words.get(old,0)
            or lex.frequency(editor,b,j)>0 or gr.SITE.search(word)
            or re.search('[〇零一二三四五六七八九十百千万亿两]',a[i]+b[j])):return result
    x,trace=editor.analyze(current,context=history,faithful=True)
    y=current[:pos]+a[i]+current[pos+1:]
    if (x!=y or core.competing(current,y,history) or editor.keep_entity(current,y)
            or any(v and 'fallback'in k0.lower()for k0,v in trace.items())):return result
    # No separate inference for any text that cannot match exactly.
    joined=a+'。'+current
    projected,details=editor.analyze(joined,context='',faithful=True)
    if (projected!=a+'。'+y or any(v and 'fallback'in k0.lower()for k0,v in details.items())):return result
    for phrase,at in ((a+'。'+b,[i,len(a)+1+j]),(b+'。'+a,[j,len(b)+1+i]),(b,[j])):
        margins=gr.read_pair(editor,phrase,at,a[i]*len(at),b[j]*len(at))
        if margins is None or min(margins)<4.5:return result
    return history+y,dict(trace,paragraphContext=1,externalContext=0,replayedClause=1)


def review(editor,text,prior,result):
    value,trace=result
    if (value!=text or not 5<=len(text)<=480 or len(prior)>distance19.HISTORY
            or len(text)+len(prior)>480 or 'context' not in editor.heads.text
            or any(trace.get(k)for k in inner.UNCHANGED)
            or any(v and 'fallback'in k.lower()for k,v in trace.items())):return result
    if len(prior)+len(text)<95:return result
    import polish19 as core
    full=(prior+'。' if prior else '')+text
    if (literal(text,prior) or any(z.search(full)for z in (BOUNDARY,carry19.HARD,near.LITERAL,near.SPEAKER,near.PAIR,
            respect19.EXACT,relations19.LABEL,core.SCOPE_BREAK,core.LITERAL,lex.DANGER))
            or near.BLOCK.search(duration(carry19.waiting(full))) or reported19.retain(full)
            or core.multiple(text,prior) or relations19.distinction(full) or respect19.different(text,prior)):return result
    candidates=list(matches(editor.index,prior,text))
    if len(candidates)!=1:return result
    a,b,i,j,l,r,pos,src=candidates[0]
    word=a[i-l:i+r+1]
    old=b[j-l:j+r+1]
    if full.count(word)!=1 or full.count(old)!=1:return result
    if distance19.COMPETING.search(full) and not (
            '还有个'in b[j+1+r:] and not distance19.COMPETING.search(full.replace(b,b[:j+1+r]))):return result
    new=text[:pos]+a[i]+text[pos+1:]
    if (prevent(text,prior,new,editor) or core.competing(text,new,prior) or editor.keep_entity(text,new)
            or lex.stable_reading(editor,text,prior,new,dict(referenceSpelling=1))):return result
    proof=evidence(editor,a,b,i,j,l,r)
    if not proof:return result
    return new,dict(externalContext=int(bool(prior)),contextSpelling=1,edgeReading=1,
                    maskedSupport=1,referenceConfidence=round(float(proof.confidence),6),semanticEdits=1)
