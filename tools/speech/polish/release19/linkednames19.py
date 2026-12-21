"""Additional checks for clipped noun phrases and one disputed homophone.

The earlier text is read-only. There is no persistent memory or synthesis.
A suggestion is separate from an automatic edit and includes both offsets.
"""
import re
import anchors19

from decide import RevisionFilter
from termreview19 import index
import guardrail19 as graph
import lexical19
import refer19
import textguard19 as masked
import respect19
import relations19
from polish19 import term_change

MARK = re.compile('[，,。！？；;!?]')
WORD = re.compile('[一-鿿]+')
SCOPE = re.compile(
    '新闻|报道|据说|表述|报道说|写着|写有|写的是|字样|[表题书招店]名|街名|本名|原名|艺名|网名|店名|地名|人名|姓氏|昵称|称呼|'
    '口误|讲错|改口|别动|不改|不要改|别纠正|别删|只写|同音|同名|别名|署名|读作|一字|笔名|招牌|牌子|原来|原来的|'
    '姓|照写|保留|别补|不要补|不用补|别展开|不用展开|不用改|别扩|删字|补字|拼音|翻译|理解成|'
    '缩写|简写|简称|全名|全称|全写|省略|简化|缩短|短称|代指|这个词|两个字|三个字|叫做|就是叫|那个叫|一般叫|'
    '那一家|新[的款]|旧[的款版]|各自|也有|另一|另有|不同|都可以|都能|还能选|别的|没有关系|没关系|不相关|同时|'
    '不一样|一样吗|一样的|不一定|区别|比较一下|提到的|特指|泛指|指的是|指代|分开|分两|分别|两种|两份|两[家台座套辆]|'
    '他家|你家|我家|隔壁|其实不是|并不是|他们说|她们说|听见|换[个一家]|旁边还有|那边的|只是|而是|不是|或者|'
    '家人|爸爸|妈妈|爷爷|奶奶|同事|儿子|女儿|学生|朋友|我妈|我爸|他妈|她妈|老师说|以为|也叫|'
    '商标|品牌|货号|型号|验证码|病历|治疗|医生|药|处方|单位名称|指令|人事|许可证|营业执照|'
    '保密|电话|账户|银行卡|金额|密码|转[给交账]|汇款|借款|贷款|签字|合同|发票|价格|操作|启动|关闭|支付|'
    '坐标|证件|号码|订单|发给|发往|寄给|邮寄|车牌|地址|导航|定位|通往|门牌|收件|身份证|交给|送到|接头|改成|换成|'
    '不要|不许|别再|他叫|叫他|名字|称为|朋友说|那边叫|大家叫|不同的|例子里|第二个|另一个|实际写|印出来|'
    '发音|怎么写|读音|字面|写法|别称|说法|别名|其实叫|实际上叫|一次是|称作|口号|音译|正式名称')
PROPER = re.compile(
    r'先生|女士|老板|师傅|阿姨|小姐|师父|经理|同学|教授|主任|家属|小[李王张刘林陈杨赵黄吴马周徐郑]|'
    r'胡同|派出所|花园|花苑|公寓|酒[店楼]|银行|[乡村镇市路街巷区湾县省苑园站]口?|大道|商场|股份|'
    r'科技公司|集团|大厦|小区|开发区|家园|广场|[东南西北]门|[东南西北]站|校区|门口|机场|机场路|地铁|'
    r'向[东西南北]|拐弯|跨过|转车|出口|门诊|叫我|我叫|那里是|你认识|他是|她是|[老小]板')
GENERAL = re.compile(
    r'在前面|在后面|前[一两]张|后[一两]张|[左右]边|[两三][张台种个支本条款辆所家件份批所]|上[一回次]|系列|类似|等[等类]|所有|各种|一类|这类|其他|一般|大多|通常|多数|都得|都要|都需|另外|还有哪些|还有什么|'
    r'有便宜|还有推荐|普遍|向来|常常|平时|现在流行|市面上|这年头|一般人|今年.{1,30}明年|'
    r'以前|很早|从前|老式|经典款|太奇怪|常见|定义|口语|这说法|新版|老版|旧|别家|另买|当地|特产')
UNSAFE = re.compile(r'[零〇两三四五六七八九十百千万亿]|(?:一[瓶盒台辆张个种把块套册组家]|一次性)|'
                    r'不|无|没|未|少|多|更|轻|重|高|低|新|旧|增|减|大号|小号|禁|勿|应当|必须|严禁|禁止|限制|唯一|'
                    r'颜色|金属色|大小|尺寸|公分|米长|吨|公斤|封面写|签名|年份')
CHATTER = re.compile(
    r'我们|他们|咱们|你们|她们|我|你|她|他|大家|我们俩|这个|那个|什么|怎么样|其实|没有|可是|可能|'
    r'或者|就是|一下|一会|然后|还是|今天|昨天|明天|不是|是不是|等会|好了|又要|说了|一样|觉得|'
    r'怎么|感觉|听到|看到|可以|应该|特别|非常|问题|别的|不错|有点|的时候|真的|好像|知道|本来|里面|后面|以后|还是')
DEPENDENT = re.compile(
    r'(?:手册|词典|字典|基地|图鉴|示意图|说明书|练习册|登记册|说明册|练习簿|设计图|流程图|'
    r'登记表|申请表|确认单|纪录片|纪念册|方案书|编译器|放大器|转换器|探测器|测量仪|投影仪|演奏会|'
    r'复印件|身份证|图书馆|消毒剂|指示灯|说明函|调查表|登记簿|基础班|问卷表|施工图|传感器)$')
# These short endings can stand on their own. A pattern frequently used as
# an abbreviation should only generate an offer, even if one side is rare.
HEAD = re.compile(r'会|班|展|馆|灯|站|台|桌|楼|车|包|房|店|柜|区|园|路|机|仪|图书馆|所|营|组|院|队|课|车|场|片|箱|器')
FENCE = ('keepRecord','keepLiteral','keepSpeaker','keepTerm','verbatim','reportedSpeech',
         'keepContrast','keepProperName','keepCompeting',
         'keepDisputed','keepArguments','disputedIntent','safetyVeto')


# An explicit distinction outranks the spelling and expansion heads. This
# applies after inherited edits as well as before adding a manual offer.
NON_ALIAS = re.compile(
    r'各[自有指]|不同的?|两[处地家座种名]|同音|[不没]是同|[没无]有?关系|[无不]相关|'
    r'另[一有指个外]|别[家处]|无关|没关联|没联系|两回事|并非|不一样|是两|分别|区分|辨别|另一边|'
    r'原[名文话样]|原本叫|原来的?叫|这个名字|曾用名|叫法|全称|简称|笔名|[译店街地人本艺网]名|自己写|亲笔|本来叫|'
    r'旧名|新名|故意|别写|别改|别合|不要改|不要写|不改名|不用改|保留|照抄|照写|以.{1,9}为准|'
    r'才[是对]|[甲乙丙][方组]|分别写|写[做作]|记作|不通用|分[开别]写|不是那个|另一条|叫.{1,8}的名字|'
    r'姓[氏一-鿿]|别认错|不能发[往给]|不能叫|而是|选的是|说的那个|在另|要区分|和它|招牌|[听看]谁的|'
    r'你写|我写的|写的是|以我说|根据原|[正区分]确的名字|错不了|听错了|写错了|别当成|别把|读作')
OWNER = re.compile(
    r'(?:我|你|他|她|咱|您)(?:们)?(?:自己|刚才|家|原来|本来)?(?:说|写|选|记|指|提|念|叫|用|订|标|想|定|去)(?:过|了)?的')
DEFN = re.compile(r'[位家各]写|甲方|乙方|原来[叫写读]|原本[叫写读]|登记[为的]|写作|写着|说的是|选的是|约的是|'
                  r'记的是|前面有个|另外|还有一|[另那这]一个|有人提过|提到过|那条|明明|之前写')
DISTANT = re.compile(r'是[你他她我咱您]们?(?:想|要|自己)?(?:去|选|订|写|说|读|指|提|定|报|记|叫|挑|选中)的|'
                     r'是[甲乙丙]方|这个名字|是我[们家]|[另那]一个|这是[另别]|和它|在另一|是他|[你他她]的那个|才是|才对')


def independent(text, history):
    if not isinstance(text,str) or not isinstance(history,str):
        return False
    current=text[:768]
    pre=history[-384:]
    if not pre and not MARK.search(current.rstrip('，,。！？；;!?')):
        return False
    joined=pre+'。'+current if pre else current
    if NON_ALIAS.search(joined):
        return True
    if DISTANT.search(current) and (pre or DEFN.search(current) or OWNER.search(current)):
        return True
    owners={m[0][0]for m in OWNER.finditer(joined)}
    return len(owners)>1


def context(text, history, terms):
    if (not isinstance(text,str) or not isinstance(history,str) or terms or not 3<=len(text)<=94
            or len(history)>90 or not text.strip()):
        return
    seq = history+('。' if history and not MARK.fullmatch(history[-1]) else '')+text
    if (not 8<=len(seq)<=94 or not MARK.search(seq[:-1])
            or not re.fullmatch(r'[一-鿿，,。！？；;!?]+',seq)
            or RevisionFilter.literal(seq) or RevisionFilter.separate.search(seq)
            or SCOPE.search(seq) or GENERAL.search(seq)):
        return
    clauses = list(WORD.finditer(seq))
    if (not 2<=len(clauses)<=4 or clauses[-1].start()<len(seq)-len(text)
            or not 3<=len(clauses[-1][0])<=45 or not 4<=len(clauses[-2][0])<=48):
        return
    if (len(set(re.findall('我|你|他|她|咱',seq)))>1
            and not re.fullmatch(r'[一-鿿]{3,8}的[一-鿿]{1,6}[你我]来[一-鿿]{1,6}',clauses[-1][0])):
        return
    if respect19.different(text,history) or relations19.distinction(text,history):
        return
    src, dst = clauses[-2:]
    if len(clauses)>2 and any(len(m[0])>7 for m in clauses[:-2]):
        return
    return seq, src, dst, len(seq)-len(text)


def nasal(index, source, target):
    # One front/back nasal coda pair. Do not infer a new spelling from
    # the distance metric alone, including for initials or silent suffixes.
    if index.distance(source,target)!=1:
        return False
    a = index.p.get(source, ())
    b = index.p.get(target, ())
    if not a or not b:
        return False
    short,long = sorted((a[0],b[0]),key=len)
    return short.endswith("n") and long==short+"g"


def possible_name(seq):
    # A common directional noun does not by itself designate a street.
    return PROPER.search(re.sub(r'路线|路径|电路|思路|线路|网络|路由','线索',seq))


def similar(editor, text, history, pieces):
    seq, src, dst, shift = pieces
    if (re.search(r'小名|男孩|女孩|男生|女生|门店|名字|大学|叫|简称|同音|是个|写|小朋友|称他',seq)
            or len(seq)>80):
        return
    # A concrete subject starts the follow-up sentence. Before running any
    # masks require the unique other form, with exactly one homophone.
    i = editor.index
    suffix = dst[0]
    candidates = {}
    for a in range(len(src[0])-2):
        old = -1
        n = 0
        while n<min(10,len(suffix),len(src[0])-a):
            x,y = suffix[n],src[0][a+n]
            if x!=y:
                if old!=-1 or (i.distance(x,y)!=0 and not nasal(i,x,y)):
                    break
                old = n
            n+=1
        if n<3 or old<0:
            continue
        original, target = suffix[:n],src[0][a:a+n]
        approximate = i.distance(original[old],target[old])!=0
        frequency = lexical19.frequency(editor,target,old)
        if (approximate and (not 4<=n<=8 or not 0<old<n-1 or a+n!=len(src[0]))):
            continue
        if possible_name(seq):
            # A disputed character may resemble a place suffix. Require
            # a medial position inside a lexical unit, and no other sign
            # of a place. A real street ending remains fully protected.
            at = dst.start()+old
            if (approximate or not 0<old<n-1 or frequency<9
                    or possible_name(seq[:at]+'字'+seq[at+1:])
                    or i.words.get(target,0)<7):
                continue
        if (CHATTER.search(target) or UNSAFE.search(original+target)
                or seq.count(original)!=1 or seq.count(target)!=1
                or n==3 and old!=1 or n==4 and old==0
                or lexical19.frequency(editor,original,old)>0
                or frequency<(5 if approximate else 6)
                or re.search('[的了和对用把在说到给叫]$',target)
                or re.match('^[是买去到给叫这那]',target)):
            continue
        candidates[old,target[old]] = original,target,a+old
    if len(candidates)!=1:
        return
    (j,ch),(heard,word,k) = next(iter(candidates.items()))
    first = masked.masked(editor,suffix,j,ch)
    second = masked.masked(editor,src[0],k,heard[j])
    near = i.distance(heard[j],ch)!=0
    if (not first or not second or first[0]<(4.5 if near else 9)
            or second[0]>(-6.5 if near else -7.5)):
        return
    pair = masked.masked(editor,seq,dst.start()+j,ch)
    if near:
        isolated=masked.masked(editor,heard,j,ch)
        if (not pair or pair[0]<12 or pair[1]<-.08 or first[1]<-5
                or not isolated or isolated[0]<6 or isolated[1]<-3.5
                or lexical19.frequency(editor,suffix,j)!=0 or possible_name(seq)):
            return
    elif (not pair or pair[0]<14 or pair[1]<-2
            or first[1]<-1 and (len(heard)<5 or lexical19.frequency(editor,word,j)<10)
            or lexical19.frequency(editor,word,j)<7 and min(first[0],-second[0],pair[0])<15):
        return
    p = dst.start()+j-shift
    value = text[:p]+ch+text[p+1:]
    if (value==text or relations19.veto(text,value,history)
            or word not in value or text[p]!=heard[j]):
        return
    result=dict(contextSpelling=1,independentMasks=1,followUp=1,externalContext=int(bool(history)))
    if near:result['nasalContext']=1
    return value,result


def expansion(editor, text, history, parts, *, offer):
    seq, src, dst, shift = parts
    # Require a shared left and right anchor in separate clauses. The
    # candidate is selected by the existing context head before rescoring.
    if (not hasattr(editor,'heads') or 'context' not in editor.heads.text
            or dst[0][:2] not in src[0] or src[0].count(dst[0][:2])!=1
            or not 4<=len(dst[0])<=36 or CHATTER.search(dst[0][:2])):
        return
    plans = refer19.proposals(seq,editor.score('context',seq),editor.index,shift)
    if not plans:
        return
    top = plans[0]
    if (top.mode!=1 or top.confidence<.996 or top.boundary<-.07
            or any(z.score>top.score-1.7 and (z.donor!=top.donor or z.removed!=top.removed
                   or z.recipient!=top.recipient) for z in plans[1:])):
        return
    a,d = top.donor
    b,c = top.removed
    i,j = top.recipient
    if (not src.start()<=a<b<c<d<=src.end() or not dst.start()==i<j<dst.end()
            or not 2<=b-a<=6 or not 1<=d-c<=6 or not 2<=c-b<=8 or not 5<=d-a<=14):
        return
    full, short, missing = seq[a:d],seq[i:j],seq[b:c]
    left,right = seq[a:b],seq[c:d]
    if (seq.count(full)!=1 or seq.count(short)!=1 or seq.count(left)!=2
            or short!=left+right or len(set(short))<3 or not WORD.fullmatch(full)
            or any(p.search(full) for p in (UNSAFE,CHATTER))
            or re.search(r'功能|有的|里面|[的了和给对把在说到叫]$|^[是做拿买去到给叫这那]',full)
            or re.search('比如|也算|老家|我去|你去|也去|够用吗|哪一种|哪个型号|不是同|估计|哪台|两个地方',dst[0])
            or re.search(r'^(?:也|还要|都|也有|另|一般|是旧|有什么别|应该|那边|是在|其实|我|你|他|她|是我|自己)',seq[j:dst.end()])
            or '和'+short in seq or '和'+full in seq):
        return
    if (seq.count(left+missing)!=1 or seq.count(missing+right)!=1
            or seq.count(missing)>1 or graph.opposed(src[0],dst[0])
            or refer19.RISK.search(full)):
        return
    position = i-shift
    prior = a<shift
    offset = a if prior else a-shift
    source = history if prior else text
    if source[offset:offset+len(full)]!=full or text[position:position+len(short)]!=short:
        return
    if (prior and d>len(history)) or (not prior and offset<0):
        return
    idx = editor.index
    joint = graph.joined(idx,short,len(left))
    if joint>=6 or idx.words.get(short,0)>=6:
        return
    side = graph.joined(idx,full,len(left)+len(missing))
    if not offer and (top.confidence<.9994 or not 3<=len(short)<=6 or not 1<=len(right)<=2):
        return
    direct = (DEPENDENT.search(full) and not (len(right)==1 and HEAD.fullmatch(right))
              and not possible_name(seq) and side>=7)
    scores = graph.local_score(editor,dst[0],len(left),missing)
    if not scores:
        return
    gain = masked.gain(scores)
    if offer:
        # A regular class word, location, colour or model family is a
        # poor expansion target even if the long noun fits the sentence.
        if (re.search('口腔|诊所|保险|急救|安防|医疗|儿童药|驾驶证|护照|户口|验证码|转账|防火|交警',full)
                or re.search('站口|幼儿园|车站|小区|度假村|(?:馆|巷|乡|街|城|村|坊|路|镇|俱乐部)$',short)
                or len(right)==1 and right in '灯车桌杯椅糖粉箱柜盒厂包馆片所院床壶盆瓶袋纸鞋饭店菜房书'
                or not side and len(left)<3 and gain<7
                or len(right)==1 and gain<8 and side<4):
            return
        if gain<4 or (len(right)==1 and not side and gain<6):
            return
        return dict(shorter=short,longer=full,location=index(text,position),prior=prior,
                    donor=index(source,offset),confidence=round(float(top.confidence),5))
    # Only a broken compound with support across the inserted seam can
    # become automatic. General descriptions and ordinary abbreviations
    # must remain available to the author.
    direct = (direct and gain>=10 and max(scores[:2])<=-4
              and min(scores[2]-scores[0],scores[3]-scores[1])>=1.
              and (len(right)==1 or graph.joined(idx,full,len(left))>=7))
    if not direct:
        if (possible_name(full) or possible_name(short) or joint
                or not anchors19.validate(editor,seq,src[0],short,full,len(left),missing,
                                          seq[j:dst.end()],top.confidence,scores,gain)):
            return
    value = text[:position]+full+text[position+len(short):]
    if relations19.veto(text,value,history):
        return
    return value,dict(textRestored=1,textMulti=1,textCharacters=len(missing),referenceCopy=1,
                      maskedSupport=1,externalContext=int(bool(history)),contextMethod='compound' if direct else 'ending')


def check(editor,text,history,terms,result):
    if not isinstance(text,str) or not isinstance(history,str):
        return result
    base = RevisionFilter.protect(text,history,result)
    if independent(text,history):
        return base if base[0]==text else (text,dict(keepDistinct=1))
    if (result[0]!=text or terms or not hasattr(editor,'index')
            or any(result[1].get(k) for k in FENCE)
            or any(v and 'fallback' in k.lower() for k,v in result[1].items())):
        return base
    parts = context(text,history,terms)
    if not parts:
        return base
    changed = similar(editor,text,history,parts)
    if not changed and not result[1].get('keepIdentity'):
        changed = expansion(editor,text,history,parts,offer=False)
    if (not changed and not any(result[1].get(k) for k in ('keepIdentity','keepShort','keepProperName'))
            and not possible_name(parts[2][0])):
        extra=anchors19.clipped(editor,parts,UNSAFE)
        if extra:
            start,short,full,donor=extra
            value=text[:start]+full+text[start+len(short):]
            if (text[start:start+len(short)]==short and not relations19.veto(text,value,history)
                    and not refer19.RISK.search(full)):
                changed=value,dict(textRestored=1,textMulti=1,textCharacters=len(full)-len(short),
                                   externalContext=int(bool(history)),referenceCopy=1,maskedSupport=1,
                                   contextMethod='clipped')
    if not changed or term_change(text,changed[0],terms):
        return base
    return respect19.check(editor,text,history,changed)


def inspect(editor,text,history,terms,existing):
    if (not isinstance(text,str) or not isinstance(history,str) or not hasattr(editor,'index')):
        return existing
    merged = history[-384:]+'。'+text
    if (independent(text,history) or RevisionFilter.literal(merged) or RevisionFilter.separate.search(merged)
            or GENERAL.search(merged) or re.search('是旧|别买|有的是|写成|说法|字面|原[文样]|新旧|两种|两份|不补',merged)):
        return
    if existing:
        # Two common standalone words can be an intentional short label.
        # If a short internal qualifier adds little support at the seam,
        # avoid prompting the writer to expand an ordinary expression.
        ab=existing['shorter']
        full=existing['longer']
        if (len(ab)==4 and 6<=len(full)<=7 and full.startswith(ab[:2]) and full.endswith(ab[2:])
                and min(editor.index.words.get(ab[:2],0),editor.index.words.get(ab[2:],0))>=6):
            for clause in WORD.finditer(text):
                if clause[0].startswith(ab) and index(text,clause.start())==existing['location']:
                    scores=graph.local_score(editor,clause[0],2,full[2:-2])
                    if scores and masked.gain(scores)<1.5:
                        return
                    break
        # A reference to a category as a whole, model comparison, or
        # a product enquiry does not establish the identity of a unit.
        if (re.search('多少钱|选择太多|[都也]能|都[有是]|款式|这个方向|这个专业|很广|更好|有货|漏音|第一次|[常经]常|'
                      '先试|有好几|那一栏|同类型|哪个好|哪种|还有别|问题吗|就业|效果如何|通常|经常|都需要',merged)
                or re.search('公共场所|停车场|会议中心|教学楼|公寓|小区|校区|医院|门诊',existing['longer'])):
            return
        return existing
    parts = context(text,history,terms)
    return expansion(editor,text,history,parts,offer=True) if parts else None
