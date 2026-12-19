"""Adjudicate independent self-repair candidates. A decision may always be withheld."""
from collections import Counter
import re
from audio18 import clean
from final18 import MEASURE
from resolve19 import FILLERS,CUT,ORDER,WHY,STAGE

DAYPART=re.compile(r'昨晚|前晚|明晚|明早|今早|清早|早晨|下午|凌晨|上午|中午|傍晚|晚上|早上|今夜|午夜|腊月|正月|'
                   r'今年|明年|去年|上周|下周|本周|这个月|下个月|上个月|今天|昨天|明天|后天|前天|下星期|这星期|下礼拜|这周')
CLOCK=re.compile(r'[一二三四五六七八九十两\d]{1,3}点')
DIRECTION=re.compile(r'左边|右边|上边|下边|里面|外面|左侧|右侧|东边|西边|南边|北边|东侧|西侧|南侧|北侧|'
                     r'东门|西门|南门|北门|正门|侧门|后门|前门|左手边|右手边')
UNSAFE=re.compile(r'千万|禁止|不准|未必|没有|不是要|别去|不允许|不能|至少|最多|不得|如果|要是|除非|另外|否则|才行|顺便|每次|可能会|临时决定')
ACTION=re.compile('先别|不去|别来|不用|不要|取消|改为|改成|一并|只要|我不|必须|不能|不许|不了|不要忘|改天再|你别|需要你|这样才|改口|不如')
DISCOURSE=re.compile(r'不对|哎不|啊不|呃不|嗯不|哦不|(?<!备)换一下|等等|等下|等一下|我说错|算了|不是|有误|口误|我改|'
                     r'更正|重说|最后|改为|改成|最终|换成|记错|搞错|说反|指错|(?:[，,。；;]|^)不[，,。；;]')
UNFINISHED=re.compile(r'(?:不对|[，,。；;]改成|[，,。；;]换成|就算了|(?:我|又|再)?想了想还是|仔细想想|我又数|算上.*一共|'
                      r'又不行|也不合适|都不行|(?<!没)算进去|刚才说|刚才讲|看完.*通知|不然还是|哎不|我又想|最后决定|就定|重新来|那就改)')
ATTRIBUTION=re.compile(r'(?:听|照|按|重复|学|模仿)?(?:他|她|那个人|你|老师|主持人|人家|别人|他们)(?:刚才?|当时|昨天|刚刚)?'
                       r'(?:说的|讲的|念的|读的|自己说|说过|提过|说是)|听不清|没听清|没听见|我只是转|我没说|他俩|'
                       r'两个(?:都|版本)|这两句|两句都|当作|复述|复读|别修改|不用修改|原封|待确认|还有争议|没商量好|都不要改|'
                       r'以后再说|要看情况|请教|投票决定|口头禅|纠正别人|台词|情景|扮演|在教(?!室|学楼|务处)|剧本|讲个笑话|打个比方|示范|不应声|分开算|回复只有|回答只有|没算错|没记错|说她|说他|说自己|俩人又|不行[。！]这次')
SCOPE=re.compile('要是|如果|万一|除非|仅限|只有|至少|最多|否则|一旦|只要|之前|之后|条件是|前提是|一律|绝对')
REASON=re.compile(r'装修|施工|来不及|不来|没来|不在|路上堵|住院|堵车|有课|有事|有会|有安排|有约|要去|没空|摔|扭|'
                  r'过敏|赶不上|走不开|腾不开|没人|有霜|起雾|天气|外面.*冷|刮风|下雨|下雪|会下|降温|有点远|涨水|'
                  r'临时|受伤|不舒服|不方便|请假|加班|关门|歇业|停业|放假|休息|店休|上班|迟到|出门了|出差|还剩|'
                  r'要接|要送|得去|怕|得赶|没赶上|还得|也得|太窄|太宽|太高|太低|太热|太冷|太挤|太远|太近|太累|'
                  r'客满|没位置|没地方|满了|无货|借出|卖完|坏了|用完|不够|没油|换了|要换|放不下|还没到|还没开|'
                  r'不吃|不喝|不喜欢|不好吃|吃不了|容易|赶时间|我不在|不合适|不合脚|得陪|停了|有客人|有点事|也要|'
                  r'来了.{0,2}位|又来|那天.*忙|手里有|不接|来不了|在忙|没票|不去了|不舒服|了很多|正好.*在|发烧')
BLOCK_REASON=re.compile('改天|条件是|打个比方|我猜你|不确定|没准|如果|因为.*所以|不是说|我没|我想想|应该是|还要.*才行|'
                        r'同意|决定|更正|别去|商量|我问|问了|不想|我记得|要不|好像|说错|得先去|大约|或者|就行|也行|也可以')
NUMBER=re.compile('[一二三四五六七八九十百千两0-9]+')
VERB=re.compile('^(?:我们|咱们|我要|你帮我|你|我|他|她|咱)?(?:想|帮我|先|来|再)?(改|定|约|给|让|找|叫|请|能|放|留|拿|加|带|搬|去|到|在|写|选|做|买|借|送|用|煮|吃|喝|看|订|换|寄|开|挑|领|装|帮|来|取|接|邀请)')
START=re.compile('^(?:再|先|还是|帮|帮我|给我|用|给|要|来|就|拿|买|选|点|换|寄|送|带|找|去|放|留|说|写|约|一起|咱们|我们|你|我|他|她)')
TWO=re.compile(r'(?:等一?下|等等|先等会|等一等|等会儿?|不对|改一下|先等等|算了|哦不|啊不|呃不|嗯不|哎不|不是|我改主意了|改为|改成|换一个|不|我刚想起来|我收回)')
MARK=re.compile(r'^[，,。；; ]*(?:[啊哦呃唔哎嗯噢呀诶]*)(?:等一?下|等等|先等会|等会儿?|不对|改一下|先等等|算了|不是|我改主意了|改为|改成|换一个|不|我收回|我刚想起来|我说错了|改口)')
LAST=re.compile(r'^(?:我)?(?:改|那就|最终还是|还是|最终决定|最后决定|最终|最后就|最后还是|最后|改为|换成|改成|我决定|先|就|决定|得|这次|那|只好|那我们就|咱们就|只要|所以|那只能)?$')
ORGANIZE=re.compile(r'^[，,。；; ]*(?:[啊哦呃哎嗯噢呀诶]*)(?:最后|最终|算了|等一?下|等等|先等会|我来|等会儿?|也不行|就|好了)[，,。；; ]*$')


def transfer_time(old,new):
    if CLOCK.match(new) and not DAYPART.match(new):
        m=DAYPART.match(old)
        if m and CLOCK.match(old[m.end():]):
            return m[0]+new
    return new


def inherit(old,new,prefix):
    a,b=clean(old),clean(new)
    if a and b and a!=b:
        for z in DIRECTION.finditer(a):
            if z.end()==len(a) and z.start() and DIRECTION.fullmatch(b):
                base=a[:z.start()]
                if len(base)<=7 and not SCOPE.search(base) and not UNSAFE.search(base) and not re.search(
                        '还是|从|不是|就是|往|到|去|回|就|有|想|说|觉得|让',base) and base not in prefix[-len(base):]:
                    return base+new
        if a.startswith('这周') and b.startswith('周') and not prefix.endswith('这'):
            return '这'+new
        # Both schedules end at the same verb, while the second elides its object.
        if b.endswith(('去','来','挑','做','读','拿','买','带','看','取','学','开','煮','接','送','办','还')):
            v=b[-1]
            if a.count(v)==1:
                head,tail=a.split(v)
                m=min(len(head),len(b)-1)
                q=0
                while q<m and head[-1-q]==b[-2-q]:
                    q+=1
                if (q>=2 and 1<=len(tail)<=5 and tail not in b and not SCOPE.search(tail) and
                        not re.search('不|没|还是|了|就|应该|会|跟|然后|了|才|给|之前|嫌|着|而且|比较|我|一起|完了|好|[0-9]',tail)):
                    return new+tail
    return transfer_time(old,new)


def maintain(text,out):
    if not out or not text or not clean(out) or out==text:
        return False
    # Never leave a second correction in an allegedly settled utterance.
    if any(v[0] not in text or text.count(v[0])>out.count(v[0]) or v[0] in ("不对","我又想","又不行") for v in UNFINISHED.finditer(out)):
        return False
    if re.search(r'(?:在|从|到|把|比|给|想|要|拿|去|取)(?:在|以为|让|比|今天|明天|昨天|等一下|才想起|你来|我又|忘了|别急)',out):
        if any(v[0] not in text for v in re.finditer(r'(?:在|从|到|把|比|给|想|要|拿|去|取)(?:在|以为|让|比|今天|明天|昨天|等一下|才想起|你来|我又|忘了|别急)',out)):
            return False
    if any(v[0] not in text for v in re.finditer('(?:去|来|取|拿|给|把|在|到|约)(?:今天|明天|后天|现在|刚才|还在).{0,6}(?:休|没|要|坏|走|迟到|有事|过来|不在)',out)):
        return False
    if any(v[0] not in text for v in re.finditer('(?:再|先|趁).{0,2}(?:要趁|东西没|饭前饭后)|(?:就|只有).{1,3}才.*才|时候去什么时候|叫他.叫他',out)):
        return False
    return True


def choose(text,previous,proposed):
    """Prefer a full swap, a later settled value or a strictly better retained frame."""
    if not proposed:
        return False
    if not previous or not maintain(text,previous) or previous==text:
        return True
    y,trace=proposed
    if y==previous or not maintain(text,y):
        return False
    if trace.get('reasonKept') or trace.get('doubleSwap') or trace.get('multiStage'):
        return True
    if (trace.get('revisionConfidence',0)>.96 and trace.get('revisionBoundary',-1)>-.3 and
            re.search(r'通知|我又|看完|我看|听完|我问|想了想|算了一下',previous) and
            re.search('确定(?:是|要|选|用)|最终|决定|改为|最后定|想了想还是',previous) and
            not re.search('没确定|还没定|暂定|可能',previous)):
        return True
    a,b=clean(previous),clean(y)
    if a==b:
        return False
    # If the old proposal concatenated both time slots, or stopped halfway
    # through a list of explicitly revised quantities, prefer the final value.
    if trace.get('revisionConfidence',0)>.96 and trace.get('revisionBoundary',-1)>-.33:
        early=DAYPART.findall(previous)
        final=DAYPART.findall(y)
        if len(early)>len(final)>0 and all(period in early for period in final) and (b in a or
                any(a.count(b[k:k+4])>b.count(b[k:k+4]) for k in range(max(0,len(b)-3)))):
            return True
        if DISCOURSE.search(text) and re.search('数进去|算进去|算进来|算多|算少|记错|说错|数错',previous):
            if MEASURE.search(y) and len(NUMBER.findall(text))>=3 and MEASURE.findall(text)[-1:] == MEASURE.findall(y)[-1:]:
                return True
    # Protect a period, an action or an object preserved in the earlier output.
    if any(z not in b for z in DAYPART.findall(a)):
        return False
    if trace.get('revisionConfidence',0)<.94 or trace.get('revisionBoundary',-1)<-.38:
        return False
    # Shared predicate with an elided object, shared location, or classifier.
    i=0
    while i<min(len(a),len(b)) and a[i]==b[i]:
        i+=1
    if len(b)>len(a) and a[i:]==b[i+len(b)-len(a):]:
        extra=b[i:i+len(b)-len(a)]
        if set(extra)<=set(FILLERS) or extra in ('那个','那个啊','然后','这次','去拿','我','的','的吧'):
            return False
        if extra in text and not UNSAFE.search(extra) and len(extra)<=8 and not re.search('过来.*过来|(.{1,3})去\\1',b):
            return True
    if (ORDER.search(text) and len(CUT.split(previous))>len(CUT.split(y)) and
            any(z and previous.count(z)>1 for z in CUT.split(y) if len(z)>2)):
        return True
    if re.search('上写|写着|写成|写个|填上|写下|第一行|标题写|印上|横幅|改写',text) and len(a)>len(b):
        return True
    return False

# Independent validation of the five local boundaries. Do not infer an unseen
# participant, a number, or a reason for a change of mind.
PIVOT=re.compile(r'^(?:不|不对|不是|换(?:一?下|成)|改(?:一?下|到|成|为)|算了|我收回|我改口|我(?:说|弄|记)错了?|口误|我重说|等(?:一?下|等|一等|会儿?)|先等等)(?:了|吧|啊)?$')
SETTLED=re.compile(r'^(?:(?:那|要不)?就|那就还|还是|最终|最后|最终还是|最后还是|最后就|最终就|最后决定|最终决定|最后定|最终定|那我|得|改|改成|换成|改为|改到|最后由|最后咱们|最终我们|那就先|只好)?$')
META=re.compile(r'^(?:我|又|再|哎|就|还是|刚才?|等我|现在|我再|嗯|才|又|那个|刚刚|再等|稍等)*(?:看|接到|收到|确认|核对|问过|数|查|想|想起|发现|对照|刚|等一?下|算|把.{1,7}也数|把.{1,7}也算).{0,14}(?:了|通知|一下|一眼|想|数|表|消息|去|的)$')
GIVEN=re.compile('紧急|另外|同时|顺便|还要|同样|也给|除了|不然|得看|但是|其实|要么|没定|一定|都行|还有|明明|决不能|照旧|也可以|没有|不同意|再说|问问|下次|再定|最少|只限|本来|谁知道|听说|我觉得|要不|行吗|怎么样|愿意|原谅|意思是')
OBJECT=re.compile('打开|整理|收拾|准备|购买|预约|试|领|送|看|做|带|切|买|洗|拿|烧|取|接|煮|搬|选|拔|修|借|找|交|约|还|挑|印|换|收|穿|给|喝|唱|读|煎|烤|加|放|装|等|卖|预订|订|打|交|陪|开|拍|吃|炒|借|包|拆|买|学|借|关|晒|带')
NO_COMPLEMENT=re.compile(r'给|到|完|出来|过去|回去|的|一[下点]|了|着|呢|来|去|都|就|过|是|应该|得|好|不|没|在|和|和你|还|那边|之后|之前|[你他她我它的把着为让向上下里对才]')
PLACE=re.compile('^(在|到|去|从|放在|拿到|交到|送到|搬到|约在|放到|留在|寄到|进)?([一-鿿]{0,7}?)([东南西北前后正侧大]门|[左右东南西北]边|[左右东南西北]侧|门口)$')
TIME=re.compile('周[一二三四五六日天]|星期[一二三四五六日天]|明天|明晚|后天|今天|今晚|周末|昨天|那天|[一二三四五六七八九十两0-9]+[时点]')
NEGATED=re.compile('没有|不|别|未|没|禁|无|莫|勿|除了|先别|只能|至少|可能|如果|只要')
RARE=re.compile('主张|希望|要求|说话|对我说|她说|他说|听说|认为|没定|再去|还没定|考虑|保留|[A-Za-z?？!！:“”【】]')


def carried(old,new):
    """Use a uniquely matched verb and a short direct object from the first choice."""
    if not new or CUT.search(old+new):
        return new
    target=next((x[0] for x in OBJECT.finditer(new) if x.end()==len(new)),None)
    if not target or old.count(target)!=1 or new.count(target)!=1:
        return new
    before,after=old.split(target)
    if (not 1<=len(after)<=5 or NO_COMPLEMENT.search(after) or after in new or NUMBER.search(after)
            or SCOPE.search(after) or re.search('要|应|都|又|先|用|把|拿|转|后|的|会|[，,。；;]',after)):
        return new
    common=0
    left=new[:-len(target)]
    while common<min(len(before),len(left)) and before[-1-common]==left[-1-common]:
        common+=1
    if (common>=1 or left and before and left[:1]==before[:1] and len(left)>=2 or
            TIME.search(before) and TIME.search(left)):
        return new+after
    return new


def transfer_location(a,b):
    left,right=PLACE.fullmatch(a),PLACE.fullmatch(b)
    if (left and right and left[1]==right[1] and left[2] and not right[2] and
            left[3]!=right[3] and left[3][-1]==right[3][-1] and
            not re.search('给|往|从|是|在|发|和|把|比|去|拿|谁|不|没|改|又|坐|说|到',left[2])):
        return (right[1] or '')+left[2]+right[3]
    return b


def stage(text,at,prob,bound):
    """Resolve intervening explanations and multi-step changes as a whole.

    The learned end of the replacement is immutable. When the cue/aside border
    jitters we require punctuation to separate the reason from both options.
    """
    if prob<.84 or bound<-.28:
        return
    p,e,q,u,v=at
    if not 0<=p<e<=q<u<v<=len(text) or u-p>64:
        return
    intro,old,move,link,last,tail=text[:p],text[p:e],text[e:q],text[q:u],text[u:v],text[v:]
    if (not old or len(last)>21 or not last or link[0] not in '，,。；;' or last[0] in '，,；;。'
            or RARE.search(text[p:v]) or STAGE.search(tail) or UNFINISHED.search(tail)
            or GIVEN.search(text[p:u]) or SCOPE.search(intro[-20:]) or not DISCOURSE.search(text[p:u])):
        return
    pieces=CUT.split(text[p:u])
    a=pieces[0]
    if len(a)>18 or not a or len(pieces)<3 or NEGATED.search(a+last):
        return
    # A verb and its surviving object may straddle a first self-repair boundary.
    if (len(pieces)==3 and move and not CUT.search(move) and CUT.search(last) and
            PIVOT.fullmatch(pieces[1].lstrip(FILLERS)) and len(CUT.split(last))==2):
        why,new=CUT.split(last)
        if (not REASON.search(why) or BLOCK_REASON.search(why) or not TIME.search(new)
                or not TIME.search(why) or not re.fullmatch('(?:今天|明天|下班|放学|上班|中午|晚上|下午|早上|顺路|先|再|路过|回家)*',intro)):
            return
        if (len(old)>5 or not new.endswith(old[-1]) or not OBJECT.fullmatch(old[-1])
                or len(move)>5 or NO_COMPLEMENT.search(move) or move in new):
            return
        return why+'，'+new+move+tail,'reason'
    if CUT.search(last):
        return
    marker=[i for i,z in enumerate(pieces[1:],1) if PIVOT.fullmatch(z.lstrip(FILLERS))]
    first=pieces[1].lstrip(FILLERS)
    if not marker and not first.startswith(('改成','改到','改为','换成')):
        return
    if not marker or marker[0]>1:
        if not re.match('改成|改到|改为|换成',first) or not (STAGE.search(link) or marker):
            return
    last_cue=pieces[-1].lstrip(FILLERS)
    reason=[]
    for i,z in enumerate(pieces[1:-1],1):
        z=z.lstrip(FILLERS)
        if not z or i in marker or META.fullmatch(z):
            continue
        if re.search('也不行$|也不对$|都不行$|^不行$',z):
            continue
        if REASON.search(z) or re.search('想做|想吃|太.{0,2}了$|明天要|得上班|没法|忘了带',z):
            if BLOCK_REASON.search(z) or len(z)<3 or len(z)>17:
                return
            reason.append(z)
            continue
        # Only a short intermediate alternative may disappear. Never discard
        # a clause that looks like an explanation, deadline or condition.
        if (len(z)>12 or re.search('不|没|别|过了|才|也要|因为|得|需要|还没|去不了|有事|约好|改天|想起|下次|突然|改天|以后|之前|至少|一定|都|太|已经|要去|要我|找我',z)
                or not (z.startswith(('改成','改到','改为','换成')) or len(z)<=max(len(a),len(last))+1)):
            return
    if len(reason)>1:
        return
    why=reason[0] if reason else ''
    if why:
        if not SETTLED.fullmatch(last_cue) or len(a)<2 or len(last)<2:
            return
        if not (why in move or why in link and len(pieces)>=4):
            return
        if move and not CUT.search(move):
            return
        if re.search('未必|不一定|没准|没想好|别人|另一个|人家|他俩|它们',why):
            return
        last=transfer_location(a,last)
        last=carried(a,last)
        if a.startswith(last) and a[len(last):] in ('饭','菜','球','书','面','课','票','画'):
            last=a
        if a.startswith('约') and last.startswith('约') and re.match('约[他她你我]',a) and TIME.match(last[1:]):
            match=TIME.search(a)
            dest=TIME.search(last)
            if not match or not dest or not why.startswith(a[1]+'那天'):
                return
            common=a[match.end():]
            stem=last[dest.end():]
            if len(stem)<2 or not common.startswith(stem) or len(common)-len(stem)>4 or NEGATED.search(common):
                return
            why=a[1]+match[0]+why[3:]
            last='约'+a[1]+dest[0]+common
            if intro in ('我们','咱们'):
                intro=''
        if why[:1] in ('他','她') and why[0] not in intro and not why.startswith(('他周','她周','他星期','她星期')):
            entity=re.match(r'(?:让|叫|请|约|找|给)([小老阿][一-鿿])(?:做|去|带|来|拿|陪|帮|给|当|开|接|走|代|管|看|签|送)',a)
            if not entity or entity[1] not in tail:
                if re.search('让(?:孩子|小孩|弟弟|妹妹|哥哥|姐姐|小朋友|他|她)$',intro) and not last_cue.startswith('最后'):
                    return intro+last+'，'+why+tail,'reason'
                return
            why=entity[1]+why[1:]
        if intro in ('我想','我原来想说','我刚才想说','我说','我想说','我本来想说'):
            intro=''
        if intro.endswith('让') and last_cue.endswith('由') and why[:2] in text[p:u]:
            return intro[:-1]+why+'，'+last_cue+last+tail,'reason'
        if last_cue in ('得','改','最后咱们','最终我们','只好','那就先') and not intro.endswith(last_cue):
            last=last_cue+last
        if last_cue=='还是' and re.match('(?:我|你|他|她|咱们|我们)(?:来|去|自己|负责)',last):
            last=last_cue+last
        if last_cue=='那就还' and a==last:
            last='就'+last
        if re.match('^你先$',intro) and last_cue=='最后':
            intro=intro[:-1]
        if not intro and not VERB.match(last) and not re.search('最后|最终|给|开|去|需要|得|我|你|他|试|来|帮|等|要',last):
            return
        if intro.endswith(('一杯','一碗','一份','一盘','一点')) and not re.search('我|你|他|她|因为|有点',why):
            return intro+last+'，'+why+tail,'reason'
        return why+'，'+intro+last+tail,'reason'
    if not STAGE.search(link) and not re.search('按.{1,5}$|最后定|最后决定|最终定',link):
        return
    if not re.fullmatch(r'(?:最后|最终)(?:定|定了|决定|确认|还?是|选|改成|选用|定在|选了|用|改为|订|就|要|定为)?|(?:还是)?按[一-鿿]{1,5}|',last_cue):
        return
    if len(pieces)<4 or len(last)<2 or len(last)>len(a)+6:
        return
    tailpos=move
    if move and CUT.search(move):
        if not META.fullmatch(move.strip('，,。；;')):
            return
        tailpos=''
    if tailpos:
        if (not TIME.fullmatch(old) or not TIME.fullmatch(last) or len(tailpos)>8 or NEGATED.search(tailpos)):
            return
    if a==last:
        if last_cue not in ('最后决定','最终决定','最终确认') or intro.endswith('第'):
            return
        intro=last_cue+intro.removeprefix('先')
    elif not intro and last_cue in ('最后定','最终定','最终决定','最后决定'):
        intro=last_cue
    elif '按' in last_cue and last[0] in '写选买用拿印装穿填买定送':
        prefix=last_cue[last_cue.find('按'):]
        if intro.endswith(last[0]):
            intro=intro[:-1].removesuffix('就')
        intro+=prefix
    elif intro.endswith('换成') and last_cue.endswith('用'):
        intro=intro[:-2]+last_cue
    if a.startswith('在') and last.startswith('在'):
        last=transfer_location(a,last)
    return intro+last+tailpos+tail,'stage'
