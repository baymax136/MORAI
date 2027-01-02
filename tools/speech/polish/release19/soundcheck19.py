"""Ground a missing short phrase in audio from its own time interval.

The first trigger uses only the original, request-local acoustic track.
No previous turn, reference, ASR prompt, cached answer or list of examples.
"""
import re
import numpy as np

from audio18 import GLYPH, clean, review as reread
from listen19 import moment
from relisten19 import mute
import retake19 as view
from retakecheck19 import BARRIERS, NOISE, LITERAL
from decide import RevisionFilter

HAN = re.compile('[一-鿿]+')
SURFACE = re.compile('[一-鿿，,。！？!?、]+')
BOUND = re.compile('姓名|公司|地区|品牌|学校|网址|密码|口号|名叫|商标|小区|这几个字|专有|拼音|同音|叫做|身份证|名字|原样|不要改|照写|原话|专名|简称|读音|留着|保留|别改|逐字|引用|台词|诗词|词本身|词语|古诗|拼写|病|医疗|病历|请假|付钱|文件|发给|转交|转给|贷款|药|人名|请问|联系人|预约|航班|价钱|人民币|借钱|报销|支票|元钱|钱包|发票|账户|银行|车牌|信用|代码|助记|(?:拨|打)电话|电话号|号码|订单|下单|金额|公斤|签约|密码')
TENSE = re.compile('当时|原先|其实|然后|刚才|一直|已经|可能是|的话|后来|好像|刚刚|确实|原来|就是说|'
                   '这个|那个|以后|一些|接着|大概|之后|终于|当初|还有|接下来|有时候|另外|之前|刚好|'
                   '而且|特别是|有一点|比如说|还有一个|而是|相当于|也就是说|对吧')
UNSAFE = re.compile('不[能许行可以要准必].{0,4}(?:发|借|交|拿|动)|'
                    '改成|换成|改到|还是说|不对|我说错|转账|付[费款钱]|第[一二三四五六七八九十]|'
                    '清空|权限|允许|禁止|确认|延期|没决定|正式|撤销|取消|声明|删除|汇款|停止|密码|改口|签名|'
                    '或者说|叫做|剂量|发病|事故|审核|收到|开票|口令|指令|执行|授权|病情|风险|公里|公斤|单价|发货|下单|'
                    '经办|开户|专用|书面|身份|属于|患者|当事人|打款|手术|处分|委托|交付|预约|需要钱|打钱|'
                    '叫作|上面写|门牌|证据|前面说|他说|她说|你说|听说|千万|几号|几点|同名|拼音|写作')
SENSITIVE = re.compile('不|没|无|别|未|莫|非|勿|否|仅|唯|只|第|再|多|少|有|应|肯|必须|'
                       '你|他|她|咱|您|它|们|会|能|该|要|可|叫|让|给|块|元|岁|星期|礼拜|'
                       '时|点|天|月|年|名|路|市|区|省|站|村|县|公司|老师|女士|先生|学校|生意|老板|'
                       '加|减|开|停|删|转|账|收|错|发|改|换|行|准|几|约|钱|卖|买|合同|交|工资|'
                       '张|李|王|陈|刘|赵|黄|孙|周|吴|徐|郑|林|校|单|订单|早|晚|一定|正好')
DIGIT = re.compile(r'[零〇两二三四五六七八九十百千万亿]')
PARTICLE = re.compile('[唉嗯额呃哦噢呀嗨哈呵哎哟喔啊诶哼的吧呢吗了这那就嘛啦么]')
BLOCK = BARRIERS+('keepOriginal','crossTalk','manualTime','keepProperName','keepCompeting',
                  'keepHistory','keepContrast','keepSpokenLiteral','keepOriginalSpan','keepCritical',
                  'isolatedSpeech','crowded','pairedReview','uncertainWord','disputedJoin','speakerConflict')


def scan(track,text,pcm):
    """Select one potential omission or one very short clipped opening."""
    if (not 5<=len(text)<=104 or not SURFACE.fullmatch(text)
            or not getattr(track,'events',None) or getattr(track,'simultaneous',None) is None):
        return
    ms = len(pcm)//32
    if (not 900<=ms<=17000 or BOUND.search(text) or UNSAFE.search(text)
            or RevisionFilter.literal(text) or NOISE.search(text) or LITERAL.search(text)):
        return
    x = clean(text)
    units,holes,path = track.hypotheses(text)
    if (len(units)!=len(x) or not 5<=len(x)<=90 or len(path)<4 or len(path)<len(x)*.53
            or not np.isfinite(track.simultaneous).all()):
        return
    events = track.events
    found = []
    for hole in holes:
        a,b = hole.a,hole.b
        if (hole.before<1 or hole.after<1 or b-a>1 or not 2<=hole.missing<=4
                or min(a,len(x)-b)<2 or b>a and not PARTICLE.fullmatch(x[a:b])):
            continue
        peaks = events[hole.u:hole.v]
        lo,hi = events[hole.u-1].frame,events[hole.v].frame
        if (not 3<=hi-lo<=20 or max(p.probability for p in peaks)<.73
                or min(p.probability for p in peaks[:hole.missing])<.40
                or track.simultaneous[lo:hi+1,:2].max()>.08
                or len(path)<len(x)*.79):
            continue
        found.append(('inside',a,b,peaks,hole.missing))
    if len(found)==1:
        return found[0]
    if (found or not 6<=len(x)<=16 or not 1030<=ms<=2850 or len(x)/ms<.00365
            or DIGIT.search(x) or track.simultaneous[:,:2].max()>.12 or events[0].frame>5
            or len(path)>len(x)-2 or len(path)<len(x)*.60):
        return
    loc = dict(path)
    absent = [j for j in range(3) if j not in loc]
    if not absent or sum(j in loc for j in range(3,len(x)))<max(3,(len(x)-3)*.50):
        return
    if not any(e.probability<.64 and e.frame<8 for e in events[:4]):
        return
    return 'opening',0,max(absent)+1,None,None


def alternatives(net,pcm,text,state):
    import audio19
    packet = state.get('packet')
    if packet is None:
        packet = reread(net,pcm,initial=text)
        state['packet'] = packet
    if not audio19.validate_packet(packet,pcm) or packet['heard'][0]!=text:
        return ()
    return tuple(clean(v)for v in packet['heard'][1:])


def hear(net,pcm,plan):
    sample = view.render(pcm,plan)
    if not sample:
        return ''
    return clean(net.mandarin(sample))


def localize(x,word,y,a):
    """Match the inserted copy at this slot even if a word recurs later."""
    left,right = x[max(0,a-2):a],x[a:a+2]
    return (y.count(left+word+right)==1 and y.count(word)>x.count(word)
            and not x.count(word) and x.count(left+right)==1)


def inside(track,net,pcm,text,zone,state,info):
    _,a,b,peaks,size = zone
    x = clean(text)
    first = hear(net,pcm,view.GAIN)
    word = first[a:a+size]
    if (not TENSE.fullmatch(word) or x[:a]+word+x[a:]!=first
            or not localize(x,word,first,a) or DIGIT.search(x[max(0,a-3):a+3])
            or any(ch in x[a-1:a+1] for ch in ('没','未','别','勿','无','不'))):
        return
    for ch,event in zip(word,peaks[:size],strict=True):
        if event.phone not in track.alphabet.mapping.get(ch,()):
            return
    sound = peaks[:size]
    begin = max(0,moment(sound[0])//16-125)
    end = min(len(pcm)//32,moment(sound[-1])//16+225)
    if not 220<=end-begin<=1250:
        return
    if info.get('manual'):
        left,right = info.get('reviewMs',(0,0))
        if not left-120<=begin<end<=right+120:
            return
    sx,sy = track.likelihood(x),track.likelihood(first)
    if sx is None or sy is None or sy-sx<3.2:
        return
    heard = alternatives(net,pcm,text,state)
    if first not in heard or any(s not in (x,first) for s in heard):
        return
    if any(hear(net,pcm,plan)!=first for plan in (view.HIGH,view.EDGE)):
        return
    duration = len(pcm)//32
    width = end-begin
    before = begin
    after = duration-end
    # Leave the words on both sides intact. Long pauses can put the
    # second neighbour well over a second away from the contested word.
    if max(before,after)<width+1450:
        return
    other = duration-width-150 if after>=before else 150
    if other<0:
        return
    quiet = mute(pcm,begin,end)
    # A displaced control must keep both immediate anchors. A second
    # copy already in the original sentence never validates this slot.
    control = mute(pcm,other,other+width)
    if not localize(x,word,hear(net,control,view.GAIN),a):
        return
    for plan in (view.GAIN,view.HIGH):
        reduced = hear(net,quiet,plan)
        if not reduced or word in reduced or abs(len(reduced)-len(x))>4:
            return
    units = track.alphabet.split(text)
    start = units[a].start
    value = text[:start]+word+text[start:]
    if clean(value)!=first:
        return
    return value,dict(review=1,detected=1,possibleMulti=1,accepted=1,multi=1,added=size,
                      agreement=heard.count(first)+3,windows=6,offsetChecks=1,mutedChecks=2,
                      confirmedJoin=1,ctcGain=round(sy-sx,3),reviewMs=[begin,end])

def local_scores(editor,x,first,last):
    """Masked scores with no access to the donor or the other reading."""
    if not 0<=first<last<=len(x) or last-first>6:
        return
    model = editor.semantic.load()
    ids = model.encode(x)
    samples = []
    for j in range(first,last):
        row = ids.copy()
        if ids[j+1]<5:
            return
        row[j+1] = 4
        samples.append(row)
    logits = model.predict(samples)
    scores = []
    for n,j in enumerate(range(first,last)):
        z = logits[n,j].astype(np.float64)
        scores.append(float(z[ids[j+1]]-np.logaddexp.reduce(z)))
    return scores


def slot(track,x,y):
    """One compressed 2-4 syllable word near the opening, with a stable
    right anchor. Allow a later homophone only if every sound remains.
    """
    if (not len(x)+1<=len(y)<=len(x)+3 or not HAN.fullmatch(y) or DIGIT.search(y)
            or UNSAFE.search(y) or BOUND.search(y) or RevisionFilter.literal(y)):
        return
    a = next((i for i,(l,r) in enumerate(zip(x,y)) if l!=r),len(x))
    if a>2:
        return
    size = len(y)-len(x)
    choices = []
    for b in range(a+1,min(len(x)-3,a+3)+1):
        s = x[a:b]
        p = y[a:b+size]
        if (len(p)>5 or len(set(p))!=len(p) or SENSITIVE.search(s+p)
                or p in x or not x[b:b+2]==y[b+size:b+size+2]
                or x.count(x[b:b+2])!=1 or y.count(x[b:b+2])!=1
                or x[b-1]==y[b+size-1]):
            continue
        if s in p and len(s)==1:
            continue
        other = [i for i in range(b,len(x)) if x[i]!=y[i+size]]
        if len(other)>2 or other and (other[-1]-other[0]>1 or len(s)<2):
            continue
        if any(SENSITIVE.search(x[i]+y[i+size])
               or not set(track.alphabet.mapping.get(x[i],())).intersection(
                    track.alphabet.mapping.get(y[i+size],())) for i in other):
            continue
        if other and (not x[-1]==y[-1] or not a):
            continue
        # No split of a name, a numeral or a pronoun set. Exclude changes
        # of people unless the same first-person utterance is supported
        # by a speaker already addressing the listener.
        if (s[0] in '小老阿大姓名' or p[0] in '小老阿大姓名'
                or '我' in s+p and not (a==1 and x.startswith('你')
                    and '我' not in x and p.count('我')==1)):
            continue
        choices.append((a,b,p,other))
    if len(choices)==1:
        return choices[0]


def opening(editor,track,net,pcm,text,zone,state,info):
    if (info.get('manual') or info.get('reviewMs') or not hasattr(editor,'semantic')
            or not re.fullmatch('[一-鿿]+[。！!?？]?',text)):
        return
    x = clean(text)
    y = hear(net,pcm,view.DOWN)
    change = slot(track,x,y)
    if not change:
        return
    a,b,word,extra = change
    if (a>zone[2] or b<zone[2]-1 or len(word)<3 or b-a<2
            or len(word)>4 or word.count('我') and word[0] not in '看听瞧帮问给'):
        return
    # The source must be locally unlikely and the expansion strongly
    # supported in isolation. No other passage is passed to the scorer.
    old = local_scores(editor,x,a,b)
    new = local_scores(editor,y,a,a+len(word))
    if (not old or not new or max(old)>-4 or np.mean(new)<-3.6
            or np.mean(new)-np.mean(old)<5.5 or min(new)<-7.2):
        return
    if not all(hear(net,pcm,plan)==y for plan in (view.GAIN,view.RELAX)):
        return
    peers = alternatives(net,pcm,text,state)
    if len(peers)!=2 or y not in peers:
        return
    for option in peers:
        if option!=y and (not option.endswith(x[b:]) or len(option)>len(x)+1):
            return
    duration = len(pcm)//32
    # Use the centre of the first unbroken anchor as the boundary.
    units,holes,path = track.hypotheses(text)
    anchor = dict(path).get(b)
    if anchor is None:
        return
    end = moment(track.events[anchor])//16
    if not 240<=end<=min(900,.61*duration):
        return
    # Check temporal specificity. A reduced signal must keep some
    # independent evidence of the unmasked suffix.
    muted = hear(net,mute(pcm,0,end),view.GAIN)
    expected = y[a+len(word):]
    if (not muted or word in muted or y[:a+len(word)] in muted
            or not any(expected[i:i+2] in muted for i in range(len(expected)-1))):
        return
    control = mute(pcm,duration-250,duration)
    if not all(hear(net,control,plan).startswith(y[:a+len(word)]) for plan in (view.GAIN,view.DOWN)):
        return
    if extra:
        # Later homophones must be independently audible after a crop and
        # acoustically supported on both spellings. Never rewrite a new
        # substantive word based only on the leading fragment.
        same = y[extra[0]+len(y)-len(x):extra[-1]+1+len(y)-len(x)]
        if (len(extra)!=2 or same not in muted or len(same)!=2
                or hear(net,pcm,view.HIGH)!=y):
            return
        lead = max(0,end-150)
        if same not in hear(net,pcm[lead*32:],view.DOWN):
            return
    value = y+text[len(x):]
    return value,dict(review=1,detected=1,possibleMulti=1,accepted=1,added=len(y)-len(x),
                      multi=int(len(y)-len(x)>=2),compressedSpeech=1,acousticSubstitution=1,
                      homophoneSupport=len(extra),agreement=3+peers.count(y),offsetChecks=2,
                      mutedChecks=1,windows=6+2*int(bool(extra)),reviewMs=[0,end])


def review(editor,net,text,state,info):
    if (not state or not hasattr(net,'mandarin') or not hasattr(net,'decode')
            or not state.get('pcm') or state.get('track') is None
            or any(info.get(k) for k in BLOCK)
            or any(v and 'fallback' in k.lower() for k,v in info.items())):
        return
    pcm,track = state['pcm'],state['track']
    where = scan(track,text,pcm)
    if not where:
        return
    if where[0]=='inside':
        return inside(track,net,pcm,text,where,state,info)
    return opening(editor,track,net,pcm,text,where,state,info)
