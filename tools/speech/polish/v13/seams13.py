"""Reconstruct incomplete turns only at real ASR seams. Refuse ambiguous commands."""
import re
from context12 import NEXT,MODAL
from engine import STRONG,NOT,REPEAT,LITERAL_CONTEXT
from phonetic13 import clean,forbidden, fixed, HAN

CUE=re.compile(r'(?:我?说错了?|口误|不对|[噢哦啊]不|更正一下|应该说|我是说)')
DANGER=re.compile(r'金额|价钱|款|账户|药|剂量|合同|支付|购买|密码|验证码|账单|退订|订单|权限|收款|地址|取消|答应|拒绝|未|如果|万一|条件|要是|只要|分别|否则|是否|还是|不能|可不|都不|[A-Za-z0-9]')
VERB=re.compile('改成|改为|换成|调成|调到|放在|约在|定在|订在|搬到|移到|选择|改到|先选|先去|更换|设为|选|放|用|穿|要|喝|拿|吃|选用|去|买|订|坐|去看|定|看')
OPEN=re.compile('把|和|给|和他|还有|还在|正在|先|再|还|打算|想要|想|需要|去|应该|可能|觉得|以为|会|在|刚|今年要|一直|准备|决定|要|这个|那个|那家|这家|是|到|等到|一下子|帮我|听说|关于|好像|有个|正在考虑|本来|有点|那份|这份|可不可以|能|刚刚|有一个|问一下|有没有')
TAIL=re.compile('^(?:附近|以后|之后|之前|的时候|旁边|对面|的|也|就|然后|才能|就能|才能够|是为|是因为|代表|不代表|了吗|吗|呢|的话|，[你我他她])')
SECOND=re.compile('反而|也要|也有|就算|不代表|因为|是为了|虽然|才能|前提|条件|次数|的意思|对不对|但是|而且|以前|分别|当然|不同|可以吗|并不|就是说|我说过|说的是|还要|旁边|对面|附近')
SCOPE=re.compile(r'我|你|他|她|它|各位|家人|朋友|同学|老师|大家|同事|经理|老板|客户|爸爸|妈妈|哥哥|姐姐|弟弟|妹妹')
NUM=re.compile(r'[零一二两三四五六七八九十百千万亿幺]')

def chain(left,right):
    """Two explicit corrections and three parallel clauses. Reuse the initial subject only."""
    a,b=clean(left),clean(right)
    if DANGER.search(a+b) or STRONG.search(a+b) or re.search('[?!？！]',left+right):
        return
    first=CUE.split(a)
    final=CUE.match(b)
    if len(first)!=2 or not final or not all(first):return
    x,y=first
    z=b[final.end():]
    if not z or CUE.search(z) or NOT.search(x+y+z) or max(map(len,[x,y,z]))>13:return
    if NUM.search(x+y+z):return
    middle=VERB.match(y)
    end=VERB.match(z)
    if not (middle and end and middle[0]==end[0]):return
    verb=end[0]
    k=x.rfind(verb)
    if k<0 or k>7 or VERB.search(x[:k]) or '和' in x[:k]:return
    values=[x[k+len(verb):],y[len(verb):],z[len(verb):]]
    if not all(1<=len(v)<=5 and HAN.fullmatch(v) and not SCOPE.search(v) for v in values):return
    if any(re.search('也|都|还是|同时|再|然后|才|或者|[和与]',v) for v in values):return
    if len(set(values))!=3:return
    return x[:k]+z+(right[-1] if right[-1] in '。，；！？,.?!' else '')

def skeleton(x):
    # Modal equivalents, not general synonyms. Never erase an object here.
    x=re.sub(r'本来|刚刚|原来|其实|原本|本身|当时|刚才|一直|平时|正在','',x)
    x=re.sub(r'觉得|感觉|认为|以为','觉',x)
    return re.sub(r'打算|准备|想要|计划|决定|希望|想|会','想',x)

def joint(a,b,wait,model,stats):
    x,y=clean(a),clean(b)
    if (not (80<=wait<=2100) or not (2<=len(x)<=11 and len(x)+1<=len(y)<=46)
        or not HAN.fullmatch(x+y) or x[0]!=y[0] or re.search('[，、；！!？?]',a)
        or fixed(x) or STRONG.search(y) or DANGER.search(x+y) or MODAL.search(x)
        or x.endswith(('啊','哦','呀','吧','呢','吗','了','过','嘛','好','啦','的')) or SECOND.search(y)
        or re.search('其实也|不会|不要|不能|没有|没去|不想|没想|却|的话',y)):
        return False
    if SCOPE.findall(x)!=SCOPE.findall(y[:len(x)+1])[:len(SCOPE.findall(x))]:return False
    direct=y.startswith(x)
    if direct and (NEXT.match(y[len(x):]) or TAIL.match(y[len(x):])):return False
    if direct and x[-1:] not in '才很刚将得能要来去先' and not any(m.end()==len(x) for m in OPEN.finditer(x)):
        return False
    # An intervening modifier may complete the same phrase. No changed subject,
    # no competing item, no unanchored text generated from the discarded turn.
    p=skeleton(x)
    restatement=len(p)>1 and skeleton(y).startswith(p)
    inserted=any(y.startswith(x[:j]) and y.find(x[j:],j+1,j+len(x[j:])+7)>j
                 for j in range(1,len(x)) if len(x[j:])>1 or (len(x)>=3 and j>=2))
    if not (direct or restatement or inserted):return False
    if not direct and NOT.search(y):return False
    stats['seamChecks']+=1
    confidence=model(x,y,wait)
    return confidence>=(.67 if direct or restatement else .87)

def changes(segments,model,stats):
    out={}
    for i in range(len(segments)-1):
        a,b=segments[i:i+2]
        if i in out:continue
        delay=b['start']-a['end']
        x,y=a['text'].strip(),b['text'].strip()
        if not 60<=delay<=2150 or not x or not y or forbidden(x+y):continue
        if REPEAT.search(x+y) or LITERAL_CONTEXT.search(x+y):continue
        z=chain(x,y)
        if z:
            out[i],out[i+1]='',z
            stats['chains']+=1
        elif stats['seamChecks']<8 and joint(x,y,delay,model,stats):
            out[i]=''
            stats['restarts']+=1
    return out
