"""Semantic scope of a spoken correction, shared by both preview generators.

The slot tests do not propose new dates, quantities, actions or participants.
A candidate must retain qualifiers outside a supported replacement.
"""
import re
from clauses19 import COUNTED,MODIFIERS,CONCRETE,UNLIKELY,OPTION,FILL
from audio18 import clean

# Legacy proposals also pass through this filter, including those for which
# the neural head abstained. Reported speech and commands stay as dictated.
REPORTED=re.compile(r'(?:[一-鿿]{1,4}(?:总|员|姐|哥|师|导|董|长|官|经理|同事|记者|编|老师|先生|大夫|医生|代表|教练|律师|客服|主任|秘书|同学|校长|教授|导演)|'
                    r'我听|转告|人家|他俩|她俩|对方|小[一-鿿]|[老阿][一-鿿])(?:刚才?|刚刚|也|之前|亲口|本来|还|对我|跟我)?(?:说|讲|告诉|念|转述|强调|回答)|'
                    r'(?:书|页面|官网|屏幕|原文|字幕|公告|手册|课本|海报|标牌|记录|通知|单据)上?(?:的原话是|说|写着|写的|写明|写在)|'
                    r'按照原文|照着念|请照录|不要动原|保留.{0,3}(?:口误|改口|原句)|逐字|两种可能|不一定|没听懂|没准|没拿定|拿不准|问一下再')
HIGH=re.compile(r'药(?!房|店|材市场|铺)|处方|服用|注射|诊断|用量|剂量|消毒液|克数|药品|签收|签约|转款|报销|开票|'
                r'密码|密令|门牌|税号|手机号|座机号码|车次|航班|运单|密码|股票|银行卡|卡号|账号|汇率|转给|转钱|账户|'
                r'(?<![A-Za-z0-9])[A-Za-z]{1,5}[-_]?\d{2,}(?![A-Za-z0-9])|'
                r'[零〇一二三四五六七八九十两百千\d]+(?:万块|万元|万美金|万左右|美金|美分|欧元|毫克|毫升|微克|片药)')
NEGATIVE=re.compile(r'(?:也|同样|都|一样)(?:不(?!对|行|合适|够|妥)|没有|没去|没来|没到|没买|没说|别|未|不能|不要)')
PRONOUN=re.compile(r'[他她它](?:们)?')
MIXED=re.compile(r'(?:是给|交给|拿给|送给|寄给|转给|发给|留给|给)(?:我|你|您|他|她|它|咱)(?:们)?(?:的|[一-鿿])?')
DAY=r'(?:大?后天|今天|明天|前天|昨天|明晚|今晚|明早|今早|(?:上上|下下|上|下|这|本)?(?:周|星期|礼拜)[一二三四五六日天])'
CLOCK=r'(?:上午|中午|下午|晚上|早上|早晨|傍晚|凌晨)?[0-9零〇一二三四五六七八九十两]{1,3}点(?:半|一刻|三刻|[一二三四五六七八九十零两\d]{1,3}分?)?'
PERIOD=r'(?:上午|中午|下午|晚上|早上|早晨|傍晚|凌晨)'
DATE=re.compile(DAY)
TIME=re.compile(CLOCK)
DURATION=re.compile(r'同一(?:个)?时间|同一时段|时间照旧|同一时刻|时间不变')
QUALIFIER=re.compile(r'(?:除非|如果|要是|仅限|万一|只有|否则|前提是|不然|必须|至少|至多|不得|可能|不一定|大概|差不多|也许|估计|千万|暂时|只能)')
MORE=re.compile(r'[，。；,;]['+FILL+r']*(?:算了还是|最后(?:还是|就|决定|定|要)|最终(?:是|还是|决定|定|要)|再换成|又改成|还是改(?:成|为|到)|等一下还是|先等等)')
OLD=re.compile('(?:(?:我|我们|咱们)?(?:本来|原本|原来|开始|起初)(?:想说|想要|要|打算|说))')
STRONG=re.compile(r'(?:(?:我|我又|刚才|我刚才)?(?:说错了?|说反了?|记错了?|口误|改口|说岔了?|看错了?|弄错了?)|不是|不|不对|改一下|换一下|更正|不对不对)')
PAUSE=re.compile(r'[，,。；; ]+')
FINAL=re.compile(r'(?:就|(?:最后|最终|算了)(?:就|还是|决定|确定)?(?:就)?)(?:定为|定在|定|选|用|改成|要|按|买)?')
MEASURE=re.compile(r'([一二三四五六七八九十百两\d]{1,4})([杯瓶个条件支箱卷张套本次位份把台盒本双碗包])')
IMPERATIVE=re.compile('送|约|换|定|买|订|拿|选|要|来|准备|找|带|留|做|坐|打印|订购|点|挑|借|改')
HESITATION=re.compile('也可以|也行|还要|还得|没准|不确定|没想好|待定|要看|能不能|行吗|你看呢|再想|或许|也不|或者|先别')


def protect(text):
    if HIGH.search(text) or REPORTED.search(text) or NEGATIVE.search(text):
        return True
    if len(set(PRONOUN.findall(text)))>1:
        return True
    recipients=[z[0].split('给',1)[1][:1] for z in MIXED.finditer(text)]
    if len(set(recipients))>1:
        if (len(recipients)!=4 or recipients[:2]!=recipients[2:][::-1] or
                not re.search('说反了|颠倒了|顺序反了',text)):
            return True
    return False


def allows(text,out):
    """Do not accept a partial decision or lose an independent day or condition."""
    if not out or text==out:
        return False
    if any(q not in out for q in QUALIFIER.findall(text)):
        return False
    if (re.search('要是|如果|万一|只有|除非',text) and DATE.search(text) and
            re.search(DAY+r'先',text) and re.search(DAY+r'再',out)):
        return False
    if DATE.search(text) and not DATE.search(out) and not re.search('月.{0,3}[日号]|[上下本这]周|隔天|当天',out):
        return False
    if DURATION.search(text) and TIME.search(text) and not TIME.search(out):
        return False
    if MORE.search(out) or OLD.match(out) and re.search('最后|最终|说错|不对|改口',text):
        return False
    if re.search(r'(?:带上|拿来|带来|买下|带走|放下|去拿|找来)[一-鿿]{1,5}(?:我|你|他|她)自己',out):
        return False
    # A size word must not eat the end of the item it modifies.
    for noun in CONCRETE.findall(text):
        if len(noun)>=2 and noun not in out and re.search('大杯|小杯|中杯|大号|小号|中号',out):
            return False
    return True


def parts(s):
    return [z.lstrip(FILL) for z in PAUSE.split(s) if z.lstrip(FILL)]


def times(old,move,link,new):
    """Keep the old clock in a date-only correction that explicitly reuses it."""
    m=re.fullmatch('('+DAY+')('+CLOCK+')',old)
    t=re.fullmatch('('+DAY+')(?:同一(?:个)?时间|同一时段|同一时刻)',new)
    if m and t and m[1]!=t[1] and not TIME.search(move) and not DATE.search(move):
        return t[1]+m[2]+move
    if (TIME.fullmatch(old) and TIME.fullmatch(new) and old!=new
            and re.fullmatch(r'[，,](?:在|到|去|从|来|给|找|和|跟)[一-鿿]{1,12}',move)
            and not re.search('不|没|可能|先|后|或者|之前|以后|刚才|我看|[零一二三四五六七八九十]',move)):
        part=re.match(PERIOD,old)
        return (part[0] if part and not re.match(PERIOD,new) else '')+new+move
    if (not move and link=='不对' and DATE.fullmatch(old)
            and re.fullmatch(DAY+'(?:'+CLOCK+'|'+PERIOD+')?',new)):
        return new


def final_answer(prefix,old,move,link,new,tail):
    """Multi-stage value update with a literal shared classifier, day or attribute."""
    seq=parts(link)
    if not 3<=len(seq)<=4 or not STRONG.fullmatch(re.sub(r"^(?:后来|刚才|仔细)?一想", "", seq[0])) or not FINAL.fullmatch(seq[-1]):
        return
    mid=seq[1]
    if len(seq)==4 and seq[2] not in ('不','不对','等等','算了','也不对','还是不对'):
        return
    if (old==mid or mid==new or re.search(r'不|没|也|再|换|只是|还是|[?？]',mid+move+new)
            or not re.match(r'^[啦吧啊呀呢了]*(?:[，,；。;!！]|$)',tail)):
        return
    if all(DATE.fullmatch(s) for s in (old,mid,new)) and not move:
        if OLD.fullmatch(prefix):
            prefix=''
        if prefix and not re.search('定|约|到|去|选|改|放在|订|等|留',prefix):
            return
        return prefix+new+tail
    units=[MEASURE.fullmatch(s) for s in (old,mid,new)]
    if (all(units) and len({z[2] for z in units})==1 and re.fullmatch('[一-鿿]{1,6}',move)
            and IMPERATIVE.search(prefix) and not UNLIKELY.search(move) and not OPTION.search(tail)):
        return prefix+new+move+tail


def slot(text,at,prob,bound):
    if prob<.97 or bound<-.22 or HESITATION.search(text) or '?' in text or '？' in text:
        return
    p,e,q,u,v=at
    if not 0<=p<e<=q<u<v<=len(text):
        return
    prefix,old,move,link,new,tail=text[:p],text[p:e],text[e:q],text[q:u],text[u:v],text[v:]
    if (not 1<=len(new)<=20 or len(move)>13 or MORE.search(tail) or
            re.search('不对|算了|改成|换成|等一下|说错|行不行|改为|改到',tail)):
        return
    chain=final_answer(prefix,old,move,link,new,tail)
    if chain:
        return chain
    cue=parts(link)
    if not cue or (not STRONG.fullmatch(cue[0]) and cue[0] not in ('等一下','等等')):
        return
    if len(cue)>2 or len(cue)>1 and not re.fullmatch('应该是|准确说|应该说|是|换成|改成',cue[1]):
        return
    if (cue[0] in ('等一下','等等') and len(cue)<2 or
            cue[0] in ('不是','不') and not PAUSE.search(link[-1:])):
        return
    scoped=times(old,move,link,new)
    if scoped and not re.search('之前|之后|以前|以后|不对|或是|另一个',prefix[-7:]+tail[:7]):
        return prefix+scoped+tail
    if (move and re.fullmatch('[一-鿿]{1,7}',move) and CONCRETE.search(move) and
            not UNLIKELY.search(move) and (COUNTED.search(prefix) or IMPERATIVE.search(prefix)
            or re.search(r'(?:一|两|三|四|五|六|七|八|九|十|[0-9])[杯份瓶盒件支只条双个](?:冰|热|温|凉|冷|常温|加冰|少冰|无糖|少糖|原味)的?$',prefix))
            and not re.search('也|另|再|或者|都|同时',tail[:6]) and
            re.match(r'^[啊哦吧呀呢了]*(?:[，,。；;！!]|$)',tail)):
        for grammar in MODIFIERS:
            if re.fullmatch(grammar,old) and re.fullmatch(grammar,new) and old!=new:
                return prefix+new+move+tail
    # An action pair can be transposed only when both predicates and their
    # arguments are copied intact in the final, explicitly repeated sequence.
    if not move and not re.search('不|没|别|也|再说|[?？]|之前|以后',old+new):
        m=re.fullmatch(r'先([^，,]{2,9})[，,]?再([^，,]{2,9})',old)
        if m and m[1]!=m[2] and len(set(m[1]+m[2]))>=3 and clean(new)=='先'+m[2]+'再'+m[1]:
            return prefix+new+tail

