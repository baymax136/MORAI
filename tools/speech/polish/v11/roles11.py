"""Classify unfinished spans by how the next clause recovers their content."""
import re
from decision import META,HARD,LEXICAL,CONNECTOR,NOUN,EMPHASIS,allowed_start,grammatical
from engine import NOT,STRONG,REPEAT
from turns import SECRET,DOUBLE
from restart import skeleton,redup,continues
from changes import CUE

# Structural differences allowed for comparison only. Text always comes from the speaker.
BOUNDARY=re.compile('如果|假如|否则|除非|是不是|要不要|还要不要|还是说|抑或|要么|对比|虽然|不仅|才会|所以说|再说一遍|说过|告诉|刚刚说|一边|既然|一面|每次都|为什么|原句|如果说|分别|各自|反而|相反|只是说|只要|之所以|就算|或者|有时.*有时')
LEXEME=re.compile('(?:上上|下下)(?:周|个|回|次|星期|学期)|人人|天生|十分|千千|真真|多多|一点点')
ROLE=re.compile('我|你|他|她|它|咱|您|老师|同学|同事|家人|妈妈|爸爸|同桌|朋友|经理|老板')
VALUE=re.compile('[a-zA-Z0-9_%￥零〇两二三四五六七八九十百千万亿幺]|一(?![个些点定般次直起下种样回份])')
SHIFT=re.compile('原来|现在|以前|当年|曾经|过去|如今|本来|后来|平时|今天|明天|昨天|以后|之前|之后|刚才|当时|将来|今年|去年')
INSERT=re.compile('(?:我|你|他|她|大家|我们|他们|你们|其实|最近|也|就|很|还|一直|已经|准备|刚才|的|是|自己|真的|原来|应该|那个|这个|可能|也许|大概|好像|当时|以前|目前|现在|原本|之前|刚|比较|先|再|一般|基本上|平时|刚刚|通常|要|最早|有时候|首先|先说){1,4}')
ABORT=re.compile('(?:我|呃|嗯|啊|那个|这个|像|就|好像|其实|可能|怎么说|对|是|会|的|在|说|才|还有|还|又|这个|那|到|去|给|想|要|准备|还有|挺|和|能|有|打算|就会|只是|很|比较|快|原来|后来|一般|不过|特别|比如|然后|这种|这样|觉得|但是|应该|可能是|关于|还是|我的|就是|如果|大概|或者)$')
TAIL=re.compile('^(?:就是指|就应该|才行|那是|你说|说的是|的人|的意思|的原因|的时候|的话|之前|之后|也|就该|就得|也是|就要|还是说|才是|都是|是因为|才能|本身|是为了|反而|不是|才会|可不)')
NEAR=re.compile(r'([一-鿿]{2,8}).{1,6}\1|([我你他她它])[^，。]{0,4}\2|([一-鿿]{2,4})(?:那个|呃|就是|嗯|对)?\3')
FILL=re.compile('(?:呃+|嗯+|额+|那个|就是|怎么说呢|对|啊|噢|诶)+')
COUNT_PREFIX=re.compile('(?:上|下|这|那|第|一共|过了|还有|有|在|还剩|就剩|只有|每|用了|等了)?[一二三四五六七八九十两]+(?:个|年|次|点|天)?')
MEASURE=re.compile('^(?:年级|个月|个人|[点级分个时几多章节次份页本岁位天年周组堂件张层段盏杯米月]|星期|礼拜)')
SYNONYMS=[
    ('觉得','感觉','认为'),('回头','稍后'),('要','想要'),('平常','平时','一般','通常'),
    ('准备','打算','想要','计划'),('一开始','最初','起初','最早'),('后面','之后','以后'),
    ('这儿','这里','这个地方'),('那儿','那里','那边','那个地方'),
    ('以前','之前','过去'),('现在','目前','如今'),('当时','那时','那会儿','那个时候'),
    ('原来','本来','原先'),('昨天','昨儿'),('刚才','刚刚'),('附近','周围','旁边')]
ALIASES={word:f'#{i}#' for i,group in enumerate(SYNONYMS) for word in group}
SUB=re.compile('|'.join(sorted(ALIASES,key=lambda t:(-len(t),t))))


def canonical(s):
    s=SUB.sub(lambda m:ALIASES[m[0]],s)
    return skeleton(s)


def interleave(early,next_part):
    """Match an already uttered predicate, possibly expanded with a specific subject."""
    size=len(early)
    if size<2 or len(next_part)<size+1:
        return
    for n in range(min(7,len(next_part)-size),0,-1):
        for cut in range(size-1,-1,-1):
            if next_part[:cut]!=early[:cut] or next_part[cut+n:size+n]!=early[cut:]:
                continue
            extra=next_part[cut:cut+n]
            if BOUNDARY.search(extra) or NOT.search(extra) or VALUE.search(extra):
                continue
            if INSERT.fullmatch(extra):
                return size+n,'insertion'
            if 0<cut<size and (early[:cut] in ('那','这','那张','那个','这张','他','你','她','我','我们','他们','这个','这家','那家','那种','这种') or size-cut>=2):
                if (n<=4 and not ROLE.search(extra) and not re.search('和|与|或者|再|但|并|才|因为|想|也|就|去|还是|又|是|结果|的确',extra)):
                    return size+n,'specific'


def anchored(early,rest):
    if rest.startswith(early):
        return len(early),'exact'
    stem=canonical(early)
    if len(early)>=2:
        for j in range(max(2,len(early)-4),min(len(rest),len(early)+4)+1):
            other=rest[:j]
            if stem and canonical(other)==stem and (len(stem)>=2 or len(early)>=4):
                return j,'variant'
        found=interleave(early,rest)
        if found:
            return found
    if re.match('^(?:我|他|她|你|我们|大家|他们|你们)',early):
        pronoun=re.match('我们|大家|你们|他们|我|你|他|她',early)[0]
        tail=early[len(pronoun):]
        if len(tail)>=2 and canonical(tail):
            for k in range(2,min(len(rest),8)+1):
                if rest.startswith(pronoun,k) and canonical(rest[:k])==canonical(tail):
                    return k+len(pronoun),'reordered'


def decide(w,m,g,a,b,p,support):
    if not (0<=a<b<len(w) and 2<=b-a<=18 and allowed_start(w,m,g,a,b)):
        return
    if any('。' in z for z in m[a:b-1]) or redup(w,m,a,b) or grammatical(w,a,b):
        return
    before=''.join(w[max(0,a-10):a])
    early=''.join(w[a:b])
    rest=''.join(w[b:b+28])
    if (not re.fullmatch('[一-鿿]+',early) or NOT.search(early) or SECRET.search(early) or STRONG.search(early)
            or BOUNDARY.search(early) or LEXEME.search(early+rest[:3]) or DOUBLE.search(early)
            or re.search('(?:再|问|找|说|听到|提醒|叫|告诉|让|拜托|问过|等|请|喊|劝|对|想起|看见|包括|听见|见到|有个|我想让|他想让)$',before) and ROLE.fullmatch(early[:1])):
        return
    if any(t.search(before+early+rest[:4]) for t in (META,SECRET,REPEAT,STRONG)):
        return
    weight=float(support[a:b,1].mean())
    broken=bool(m[b-1] or (g[b] or 0)>=90)
    if VALUE.search(early):
        # Preserve amounts and actual digit strings. Only an unfinished count
        # followed by the same syllables and an explicit unit may be joined.
        if (p>.95 and weight>.94 and not m[b-1] and COUNT_PREFIX.fullmatch(early)
                and rest.startswith(early) and MEASURE.match(rest[len(early):])
                and not re.search('电话|号码|编号|日期|价格|地址|第|房间|邮编|学号|卡号|编码|时间|口令|数字|楼层|门牌|密码|等于|乘以|加上|减去|第几|比分|订单|车牌',before+rest)
                and not re.search('^[一二三四五六七八九十两]+$',early) and len(early)>=2):
            return 'resumedCount'
        return
    if re.search(r'^(?:我|他|她|你|咱)?(?:哥|弟|姐|妹|爸|妈|爷|奶|叔|姑|姨|舅|婶|儿子|女儿)$',early) and not rest.startswith(early):
        return
    left=FILL.sub('',early,count=1) if FILL.match(early) else early
    ending=re.search('(?:呃+|嗯+|那个|啊|就是|对|噢|诶)+$',early)
    if (ending and ending.start()>=2 and rest.startswith(early[:ending.start()]) and p>.59 and weight>.54
            and not EMPHASIS.search(early) and not DOUBLE.search(early[:ending.start()]*2)):
        return 'filledRestart'
    if FILL.fullmatch(early) or LEXICAL.search(early) or EMPHASIS.fullmatch(early):
        return
    match=anchored(early,rest)
    if not match and len(left)>=2 and left!=early and early.startswith(('呃','嗯','那个','就是')):
        match=anchored(left,rest)
    if not match and len(early)>=3 and rest.startswith(early[:-1]) and len(rest)>=len(early)+2:
        if (early[-1] not in '们的过着完了就和还会想你我他她它才谁到要能与' and
            (ABORT.search(early[:-1]) or early[-1]==rest[len(early)-1]) and p>=.86 and weight>=.68):
            match=len(early)-1,'syllable'
    if not match:
        return
    j,reason=match
    head,tail=rest[:j],rest[j:]
    if (reason=='specific' and (ROLE.search(early) or len(early)<3)
            and not (early.endswith(('朋友','同学','同事','老师','室友','同桌','邻居')) and len(early)>=3)):
        return
    if (not head or len(head)!=len(w[b:b+j]) or NOT.search(head) or VALUE.search(head)
            or NOUN.search(tail) or TAIL.search(tail) or BOUNDARY.search(head)
            or (set(ROLE.findall(early))-set(ROLE.findall(head)))
            or (ROLE.search(early) and set(ROLE.findall(head))-set(ROLE.findall(early)))
            or (SHIFT.search(early) and SHIFT.search(head) and
                canonical(SHIFT.search(early)[0])!=canonical(SHIFT.search(head)[0]))
            or re.search('但是|或者|至于|因为|也许是|怎么|在哪|到底|谁|哪位',tail[:2])
            or any(HARD.search(t) or '。' in t for t in m[b:b+j-1])
            or any(v is not None and v>=2100 for v in g[b+1:b+j])):
        return
    if ('。' in m[b-1] and not ABORT.search(early) and reason not in ('insertion','reordered')):
        return
    if (reason=='exact' and (not tail or m[b+j-1] or DOUBLE.search(early*2)
            or not continues(early,rest,j))):
        return
    if reason=='exact':
        if len(early)>=2 and p>.63 and weight>.60 and ABORT.search(early):
            return 'resume'
        return
    if reason=='insertion' and early and head.endswith(early) and head!=early and tail.startswith('的'):
        return
    if reason=='variant' and len(early)>=3 and broken and p>=.28 and weight>=.22:
        return 'paraphrase'
    if ((p>=.64 and weight>=.52) or (broken and len(early)>=3 and p>=.32 and weight>=.32)):
        return 'expandedRestart'


def proposals11(w,m,g,changes,support):
    if META.search(''.join(w)) or REPEAT.search(''.join(w)):
        return
    tried=set()
    for a,b,new,p in changes:
        if new:
            continue
        reason=decide(w,m,g,a,b,p,support)
        if reason:
            tried.add((a,b))
            yield a,b,reason
    # Auxiliary tag probabilities are independent of the autoregressive span decoder.
    # Recover a missed boundary only when its left and right roles disagree.
    for b in range(2,len(w)-1):
        if support[b,1]>.38 or support[b-1,1]<.42:
            continue
        for a in range(max(0,b-15),b-1):
            if (a,b) in tried or support[a,1]<.47 or (a and support[a-1,1]>.64):
                continue
            p=float(support[a:b,1].mean())
            if p<.55 or (p<.88 and not (m[b-1] or (g[b] or 0)>=90)):
                continue
            reason=decide(w,m,g,a,b,p,support)
            if reason and reason!='resumedCount':
                yield a,b,reason
                break
