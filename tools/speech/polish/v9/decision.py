"""Constrained local edits for noisy Mandarin transcripts, with explicit abstentions."""
import re
from engine import NOT, PROTECT, STRONG, REPEAT
from turns import SECRET

FUNC=set('我你他她它咱您这那哪就还的很但然因所如把在有是能从可要到也会更又给被与让于为和而能之其及比得最向并把都才再请对去已以或所该将但')
# Bound morphemes with recurrent prefixes (e.g. a broken first syllable).
PREFIX=re.compile('公司|学校|问题|情况|其他|虽然|觉得|开始|准备|比较|需要|感觉|属于|认为|最近|继续|知道|重要|之后|其实|选择|喜欢|联系|非常|可能|如果|即使|之前|逐渐|这样|那些|已经|尤其|应该|里面|特别|时候|另外|方向|工作|到底|决定|经验|发现|存在|后来|理解|但是|经常|当地|例如|大概|因为|这种|地方|办法|活动|高中|这次|计划|完成|生活|最后|一些|各种|以后|一起|能力|实际|自己|目前|通常|刚才|突然|回来|直接|本来|找到|考虑|同学|出来|不然|很多')
DISCOURSE=re.compile('^(?:可能|觉得|就是|这样|一般|所以|然后|还有|比如|比方|本来|因为|如果|其实|但是|我们|已经|应该|这个|那个|当时|开始|后来|之前|我想|我也|需要|直接|特别是|好像|主要是|或者|的是|还有个|前面|一样|最近|从来|发现|一直|应该是|其实是)$')
EMPHASIS=re.compile('非常|真的|千万|小心|慢点|注意|行行|快点|很好|别急|不要|不能|等等|重要|好好|再见|亲爱|太好|感谢|谢谢|强调|不行|知道|拜托|太棒|抱歉|抱抱|对对|不不|是是|可以|行了|停下|别动|太多')
LEXICAL=re.compile('看看|聊聊|刚刚|慢慢|早早|想想|听听|试试|好好|天天|人人|哈哈|妈妈|爸爸|爷爷|奶奶|姐姐|妹妹|弟弟|哥哥|叔叔|太太|丁丁|宝宝|猫猫|狗狗|明明|渐渐|常常|次次|往往|走走|总之|偏偏|时时|家家|大家|说说|处处|种种|高高|点点|年年|件件|暗暗|堂堂|双双|个个|一一|只只|万万|步步|偶尔|样样|清清|真真|动动|读读|吃吃|轻轻|日日|练练|研究研究|学习学习|考虑考虑|讨论讨论|商量商量|休息休息|准备准备|高兴高兴|检查检查')
META=re.compile('原话|原样|口号|重复|再说一遍|反复|照读|原文|字面|名字叫|这个字|造句|读作|逐字|强调|一字|语气词|错字|保留|拼写|绰号|就叫|说了两|喊了|叮嘱|不许|别改|一模一样|就是我的答案')
CONNECTOR=re.compile('^(?:也|都|还得|就得|就是指|才是|就要|可就|也要|的意思|的理由|的原因|的条件|的时候|的目的|那是|谁都|这句话|是因为|也是|才算|的话|是指|这件事|取决于|得看|得先)')
NOUN=re.compile('^的(?:人|事|消息|计划|理由|朋友|同事|父母|同学|同伴|时候|家人|意思|地方|目的|想法|那个|那位|这个|那家|这家|原因|习惯|工作|问题|方式|条件|老师|司机|伙伴|邻居|订单|老板)')
HARD=re.compile('[！？!?:：；;\\n]')
HESITATION=re.compile('^(?:呃+|额+就是|呃那个|呃就是|嗯那个|嗯就是|怎么说呢)?$')
SAFE_REPEAT=re.compile(r'([一-鿿]{2,12})[，,。 ]*\1[，, ]*(的(?:同事|朋友|同学|同伴|家人|原因|意思|时候|消息|人|老师|地方|计划|工作)|就得|可就|也是|还得看|才算|这个词|的话|都得)')
BOUND_REPEAT=re.compile(r'(别动|真的|非常|快点|小心|不要|千万|等等|太好了|不是|不对|不好|注意|别急|谢谢|真的很|对|行|好吧|知道|等一下|好吃|一定要|慢一点|没事|没关系)[，,！。 ]*\1(?=，|！|。|$|[一-鿿])')


def grammatical(w,a,b):
    """A shared sound can be the end of a noun and the start of the next clause."""
    if b-a!=1 or b>=len(w) or w[a]!=w[b]:
        return False
    before=''.join(w[max(0,a-5):a])
    head=before+w[a]
    return bool(re.search('(?:机会|社会|开会|大会|学会|聚会|协会|委员会|工会|展会|约会|误会|体会|舞会|晚会|现在|存在|不在|留在|有时|还有|所有|只有|认为|成为)$',head) or
                w[a] in '我你他她它' and re.search('(?:问|告诉|提醒|通知|看见|听见|请教|跟|叫|听|看|说服|谢谢|帮|教|让|给|认识|发给|请|找|见到|送给|联系|等|相信)$',before))


def protect(text):
    return bool(SAFE_REPEAT.search(text) or BOUND_REPEAT.search(text) or
                re.search(r'可以[，,！。 ]*可以(?=[，！。？,!?]|$)|([这那]个)[，, ]+\1[，, ]*(?:不|没|才是|就是|也)',text) or
                re.search('[一-鿿]{2,6}[，,][一-鿿]{2,6}就是(?:我|指|这个|回答|同意)',text)
                or re.search(r'(?:听我说|我说的|原话是|原句|强调|着急|千万|安全)(?:.{0,6})(.{2,6})[，,！ ]*\1',text))


def allowed_start(w,m,g,a,b):
    return (0<=a<b<len(w) and not any(HARD.search(t) for t in m[a:b])
            and not any(t is not None and t>=2400 for t in g[a+1:b+1]))


def local_repairs(w,m,g,posterior,changes):
    """A proposal must fit both sides of the splice. Only delete source spans."""
    text=''.join(w)
    if META.search(text) or REPEAT.search(text):
        return
    def evidence(a,b):
        return max(float(posterior[a:b,1].mean()),max([0]+[p for l,r,new,p in changes if not new and l==a and r==b]))
    used=0
    for a in range(len(w)-1):
        if a<used:
            continue
        x=w[a]
        left=''.join(w[max(0,a-6):a])
        b=a+1
        while b<len(w)-1 and b-a<=3 and w[b]==x:
            b+=1
        # Mandarin "呃" inside a flowing clause is different from a stand-alone reply.
        if x=='呃' and len(w)>=5 and allowed_start(w,m,g,a,b) and not re.search('说|叫|声|打|喊|念|一',left[-1:]):
            if not m[b-1] or m[b-1]=='，':
                yield a,b,'filler'
                used=b
                continue
        b-=1
        if b<=a or not allowed_start(w,m,g,a,b):
            continue
        right=''.join(w[b:b+7])
        pair=''.join(w[a:b+1])
        near=''.join(w[max(0,a-2):b+3])
        if (len(x)!=1 or not re.match('[一-鿿]',x) or len(right)<2 or PROTECT.search(x) or NOT.search(x)
            or x in '嗯哈啊诶哦哎喂唉哟哇呀额对是啥行好真别' or EMPHASIS.search(pair)
            or re.search(r'(.)\1(.)\2',near) or any(m[j] in ('。','、') for j in range(a,b))
            or re.search('人叫|人名|姓名|球星|小名|称呼|说了',left)):
            continue
        strong=PREFIX.match(right)
        if LEXICAL.search(pair) or grammatical(w,a,b):
            continue
        if (x in FUNC and not m[b] or strong
                or evidence(a,b)>.81 and not m[b] and not LEXICAL.search(pair)):
            yield a,b,'stutter'
            used=b
    for a in range(len(w)-2):
        for n in range(min(9,(len(w)-a-1)//2),0,-1):
            head=''.join(w[a:a+n])
            if (PROTECT.search(head) or NOT.search(head) or STRONG.search(head) or EMPHASIS.fullmatch(head)
                    or SECRET.search(head) or not re.fullmatch('[一-鿿]+',head)):
                continue
            for step in range(0,5):
                b=a+n+step
                if b+n>=len(w) or w[a:a+n]!=w[b:b+n] or not allowed_start(w,m,g,a,b):
                    continue
                mid=''.join(w[a+n:b])
                if not HESITATION.fullmatch(mid) or not step and n<2:
                    continue
                if LEXICAL.search(head+head) or re.search('嗯|呃',head):
                    continue
                tail=''.join(w[b+n:b+n+7])
                if (NOUN.match(tail) or CONNECTOR.match(tail) or m[b+n-1] or
                    head.endswith(('我','他','她','你','们')) and tail.startswith('的')):
                    continue
                if (step and (n>=2 or head in FUNC or evidence(a,b)>.66) or
                    DISCOURSE.fullmatch(head) and (not m[b-1] or evidence(a,b)>.38)
                    or n>=4 and evidence(a,b)>.60):
                    yield a,b,'restart'
                    break


def fuzzy(w,m,g,a,b,p,support):
    if (not allowed_start(w,m,g,a,b) or not 4<=b-a<=15 or p<.72
        or support[a:b,1].mean()<.74 or not (m[b-1] or (g[b] or 0)>=100)):
        return False
    prev=''.join(w[a:b])
    tail=''.join(w[b:b+len(prev)+6])
    if (NOT.search(prev) or PROTECT.search(prev) or STRONG.search(prev) or META.search(prev+tail)
            or SECRET.search(prev+tail) or len(tail)<=len(prev)+1 or not prev[:3]==tail[:3]):
        return False
    # A shared launch followed by one dangling function word. Never absorb
    # a different name/object merely because the first few words agree.
    stem=re.sub('(?:那个|这个|我想|后来|就是|然后|有|在|的|个|那|就|把|啊|给|想|得|呃)$','',prev)
    return (stem!=prev and tail.startswith(stem) and len(stem)>=3 and
            not NOUN.match(tail[len(stem):]) and not CONNECTOR.match(tail[len(stem):]))
