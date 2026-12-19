"""Opt-in repair. Align the speaker's restatement with a local clause.

A repair frame is a verb, a repeated clause boundary or a measured value.
The restatement must be in the draft. Unresolved chains fail closed.
"""
from difflib import SequenceMatcher
import re

import dialogue17 as local
import spoken17 as g

HES = r'(?:哎呀|呃|啊|哦|噢|哎|唉|欸|诶|嗯|唔|嗨|咦|呸)'
PAUSE = r'[，,、 \t]{1,4}'
ASIDE = (rf'(?:我?(?:刚才|刚|方才|刚刚)?(?:把)?(?:这个|那个)?(?:顺序|主语|对象|名字|方向|前后|左右|时间|数量|位置|人名|姓)?'
         rf'(?:{local.MISTAKE}|拿错了|找错了|写反了|选错了|错了)|(?:再|我)?更正(?:一次|一下)?|我改口|'
         r'我(?:翻翻|想起来了|想想|查查|看下|看看|想了一下|看一下|再看一下|刚看了下)|'
         r'让我(?:再)?(?:想想|算算|看看|想一下|看一下)|说顺嘴了|我重新说|抱歉|不好意思|对不起)')
SWITCH = r'(?:最终|最后|还是|决定|改)(?:定了|决定|用|要|选|成|为|到|回|改成)'
SIGNAL = re.compile(rf'{PAUSE}(?:{HES}[，, \t]{{0,2}}){{0,3}}(?:(?:{g.WAIT}|抱歉|不好意思|不对?|也){PAUSE}?)?'
                    rf'(?P<tag>{ASIDE}|{local.HINT}|也不对|换一下|更正一次|{g.WAIT}|{SWITCH}|应该说)'
                    rf'(?:{PAUSE}(?:{ASIDE}|{SWITCH}|{HES})){{0,2}}{PAUSE}')
ATTACHED = re.compile(rf'([，,])(?:{HES})(?P<tag>应该说|换成|改成|改为|我改口|更正为|也不对|说错了|不对)'
                      rf'(?=[一-鿿])(?!了|啦|劲|的|吗|吧|了|着|过|就|才|再|先|还|又)')
CAUTION = re.compile('照着|如实|别删|不要删|先不改|记录下来|原版|完整记录|逐句|先后说|先说了|说过|'
                     '没定|再议|拿不准|不算数|也得|也能|都想|商量|更正记录|一并|一起要|另有|另外|或者|还是不是|'
                     '也不错|均可|备选|未确定|不一定|也行|不敢|先问|也可以|再核实|各自|分开|原来|旧的|'
                     '再加|再来|都写|也别|还是要看|先别定|有空再|前后都|前后对照|候选|无论|两个方案|都算|'
                     '原计划|计划是|得看|举个例|两样|保持两|说法|之后又|先别改|没有说|不代表|当时|昨天说|'
                     '提醒一下|当作|要不|是指|没错|没有错|没记错|没说错|也不是|不能改|能不能|是否|想不起来|'
                     '据说|转述|听说|另一个|不同的|对话|记录里|前一句|后一句|告诉我|不要省|发音|报销金额')
COND = re.compile('即使|如果|只要|要是|假如|倘若|一旦|假设|万一|除非')
UNSAFE = re.compile('没有|没|不能|并非|不许|不必|千万|禁止|别|勿|不要|未|不准|不想|拒绝|取消|作废|删除|保留|'
                    '对外|机密|私密|对方|发送|转发|申请|审批|确认交易|地址|验证码|证件|上报|公开|上传|转给|'
                    '或|也|另一|另外|补充|还有|加上|同时|再加|继续|好像|可能|不行|的话|一定|必须|才能|前提|核实|'
                    '本来|原定|原本|刚才|之前|事情|性质|意思|错了|不对|错误|顺便|另外|第二天再')
BREAK = re.compile('[，,；;、。！？!?\r\n]')
NUMBER = rf'(?:{g.DEC}|半)'
COUNT = re.compile(rf'(?:第|初)?{NUMBER}(?:{g.UNIT}|{local.previous.UNITS}|段|回|折|股|户|句|格|位|窑|两|钱|勺|亩|碗|捆|筐|捧|碟|把|缸|扎|幅|朵|趟|卷|壶|串|箱|套|门|班|所|课|百克|平方|节|局|圈|公里|公分|寸|层|码)(?:半|[零一二三四五六七八九十]{{1,2}}(?![年月日号分秒时点]))?')
BARE = re.compile(rf'(?:第|初)?{NUMBER}(?:半)?')
DIGIT = re.compile(r'[零〇一二三四五六七八九十百千万亿两俩半\d点.]+')
VERB = re.compile('订在|换成|改成|负责|发给|交给|借给|给到|寄给|递给|还给|送到|送给|放到|移到|搬到|挪到|带到|改为|'
                  '停在|住在|放在|坐在|聚在|挂在|排在|定在|约在|选在|站在|印成|设成|寄到|走到|'
                  '挑个|准备|选择|挑选|打印|安排|领取|集合|见面|通知|联系|提醒|出发|乘坐|'
                  '留|借|加|挑|选|订|买|带|报|念|取|穿|画|用|看|做|煮|烧|剪|练|敲|锁|捡|挑|铺|印|放|'
                  '写|拿|要|挂|加|交|递|看|走|开|叫|学|搭|坐|跑|念|吹|去|去往|停|等|排|换|找|装|寄|约|拍|领|住|留|教|收|唱|打|吃|喝')
END = re.compile('(?:才对了?|才准确|才正确|才是对的)$')
POST = re.compile('(?:就够了?|才够了?|就行了?|就好了?|就可以了?|就成了?|即可|吧|啊|啦)$')
INTRO = re.compile(r'^(?:实际上|准确地说|最后选|定为|其实|应该说|我的意思是|我说的是|改用|得是|改成|改为|'
                   r'更正为|更正成|换成|调成|改回|最后|那就|还是|应该|正确的|最终|改到|换到|是){0,4}')
WORD = re.compile(r'[一-鿿]{1,12}')
PEOPLE = re.compile(r'(?:[小老阿][一-鿿]|[一-鿿]{1,3}(?:师傅|老师|经理|同事|女士|先生|主任|医生|大夫|姐|哥|叔|婶|姨|工|总|教授|同学|律师|队长))')
ROLE = re.compile('(?P<frame>让|由|给|跟|请|交给|借给|叫|找|通知|替|向|拜托|联系|提醒|安排)(?P<who>[一-鿿]{2,4}?)(?P<task>负责|带|接|跑|去|上|帮|拿|领|送|来|发|还|办|值|代|签|打|讲|说|收|问|做|演|开|画|买|写|报|记录|主持|检查|整理|参加|打印|核对|保管|看|订|搬)[一-鿿]{0,9}$')
GOAL = re.compile('^(?:再|先|就|只|请|还|要|然后|可以|能|才|都|想|应该|我|你|这|那|他|她|它|跟|给|让|从|有|由)')
TIME = re.compile(rf'(?:{g.DAY}(?:{g.PERIOD})?|{g.PERIOD}|{g.CLOCK})')


def unambiguous(text):
    # Preserve quoted forms, all comparisons, and any ambiguity between plans.
    if local.DEFER.search(text) or CAUTION.search(text):
        return False
    masked=COND.sub('',text)
    return not g.BLOCK.search(masked) and not local.previous.REVIEW.search(text.replace('才是',''))


def scope(left):
    """Remove immutable conditions from the replacement search, remember their exact offsets."""
    found=list(COND.finditer(left))
    if found:
        edge=max(left.rfind('就'),left.rfind('再'),left.rfind('才'))
        return edge+1 if edge>found[-1].end() else len(left)
    return 0


def quantities(x,y):
    """Align a complete measurement, including ordinal, decimal and trailing half."""
    for pattern in (COUNT,BARE):
        source=list(pattern.finditer(x))
        target=list(pattern.finditer(y))
        if len(source)!=1 or len(target)!=1:
            continue
        a,b=source[0],target[0]
        unit=lambda m:DIGIT.sub('',m[0]).lstrip('第初')
        if unit(a)!=unit(b) or (pattern==BARE and (len(a[0])<2 or len(b[0])<2) and
                               not (a[0][0]==b[0][0] and a[0][0] in '初第')):
            continue
        prefix,lead=x[:a.start()],y[:b.start()]
        if lead and not prefix.endswith(lead) and lead not in ('来','要'):
            continue
        old,new=x[a.end():],y[b.end():]
        if (not old or not new or old==new or (old.startswith(new) and len(new)>1)):
            if new and not old and not POST.fullmatch(new):
                continue
            if pattern==BARE and (old!=new or COUNT.search(x+y)):
                continue
            part=b[0]
            if a[0][0] in '第初' and part[0] not in '第初':
                part=a[0][0]+part
            return prefix+part+old


def participant(x,y):
    # Predicate-led restatement with an explicit agent at the end.
    if '的是' in y:
        task,who=y.rsplit('的是',1)
        if task and x.endswith(task) and PEOPLE.fullmatch(who):
            head=x[:-len(task)]
            token=head[-len(who):]
            if PEOPLE.fullmatch(token) and local.previous.same_title(token,who):
                return head[:-len(token)]+who+task
    role=ROLE.search(x)
    if role:
        start=role.start('who')
        person=y.removeprefix(role['frame']).removeprefix('换')
        task=x[role.end('who'):]
        for n in range(min(len(task),len(person)-2),-1,-1):
            name=person[:len(person)-n]
            if (person.endswith(task[:n]) and (n or person!=y or PEOPLE.fullmatch(name))
                    and ((len(name)==len(role['who'])==2 and n) or PEOPLE.fullmatch(name))
                    and WORD.fullmatch(name) and local.previous.same_title(role['who'],name)
                    and not g.NUMERIC.search(name) and not GOAL.match(name)):
                return x[:start]+name+task
    if y.endswith('的') and len(y)>=4:
        frame=VERB.match(y)
        if frame and x.count(frame[0])==1:
            a=x.index(frame[0])
            b=x.find('的',a+len(frame[0]))
            if b>=0 and PEOPLE.fullmatch(x[a+len(frame[0]):b]) and PEOPLE.fullmatch(y[frame.end():-1]):
                return x[:a]+y+x[b+1:]


def align(x,y,weak):
    """Prefer repeated frames over treating a complete rerun as a short object."""
    if (not x or not y or len(x)>64 or len(y)>44 or UNSAFE.search(x+y) or
            re.search('(?:他说|她说|你说|提到|表示|有人说|问我|告诉)',x) or COND.search(x+y)):
        return
    if g.FILLER.fullmatch(y) or g.NEG.search(x+y) or y.startswith(('等','接着','再说','而是','然后','因为','所以','先别')):
        return
    if not weak:
        if value:=quantities(x,y):
            return value
        if value:=participant(x,y):
            return value
    if x.endswith('的是') or y.startswith('姓'):
        return
    if '的是' in x:
        stem=x.rsplit('的是',1)[0]
        act=VERB.match(y)
        if act and stem.endswith(act[0]) and y.startswith(act[0]+'的'):
            return stem+'的是'+y[act.end()+1:]
    if (not weak and x.startswith('给我') and len(x)<=6 and WORD.fullmatch(y)
            and not g.NUMERIC.search(x+y) and not GOAL.match(y)):
        return '给我'+y.removeprefix('要')
    # The new time may repeat only the start of the task.
    old_time,new_time=TIME.search(x),TIME.match(y)
    if not weak and old_time and new_time and not TIME.search(x[old_time.end():]):
        old,new=x[old_time.end():],y[new_time.end():]
        if len(new)>=2 and old.startswith(new) and not g.NUMERIC.search(old):
            return x[:old_time.start()]+new_time[0]+old
    matcher=SequenceMatcher(None,x,y,autojunk=False)
    chunks=[m for m in matcher.get_matching_blocks() if m.size]
    if chunks and not weak:
        first,last=chunks[0],chunks[-1]
        shared_end=last.a+last.size==len(x) and last.b+last.size==len(y)
        if shared_end and last.size>=2 and 0<last.a<=7 and 0<last.b<=7:
            a,b=x[:last.a],y[:last.b]
            if a.endswith('的') or b.endswith('的'):
                return
            if (abs(len(a)-len(b))<=1 and not g.NUMERIC.search(a+b) and
                    not g.PRONOUN.search(a+b) and
                    not re.search('只|再|才|还|都|总|又|很|太|更|得|先|要|让|在|从|给|是|把|请|将|就|叫',a+b)):
                return y
        if first.b==0 and first.size>=2 and first.a<=len(x)-first.size-1:
            old,new=x[first.a+first.size:],y[first.size:]
            if (len(old)<=len(new)+1 and len(new)<=len(old)+4 and not g.NUMERIC.search(old+new)
                    and not g.ROLE.search(old+new) and not first.a+first.size==len(x)
                    and (VERB.search(y[:first.size]) or first.size>=3 or y.startswith(('先','再','从','让','在','往')))):
                return x[:first.a]+y
        if len(x)==len(y) and len(y)>=4 and sorted(x)==sorted(y):
            return y
        if x.startswith('是') and len(x)==len(y)+1 and sorted(x[1:])==sorted(y):
            return '是'+y
    # A complete repeated verb may have a modifier only on the first side.
    if weak and not x.endswith('吧'):
        return
    verb=VERB.match(y)
    if verb and x.count(verb[0])==1:
        pos=x.index(verb[0])
        a,b=x[pos+len(verb[0]):],y[verb.end():]
        if (WORD.fullmatch(a) and WORD.fullmatch(b) and not g.NUMERIC.search(a+b) and
                not g.ROLE.search(a+b) and not g.GIVING.search(a+b) and
                len(a)<=len(b)+1 and not re.search('并且|之后|然后|再|之前|以后|之前|还有|另外|跟|给|对',a+b)
                and not (verb[0] in ('给','让','请','交给','借给') and len(a)!=len(b))):
            return x[:pos]+y
    if weak or not WORD.fullmatch(y) or g.NUMERIC.search(y) or GOAL.match(y) or g.ROLE.search(y) or verb:
        return
    if '是' in x:
        head,tail=x.rsplit('是',1)
        if WORD.fullmatch(tail) and len(tail)<=len(y)+2 and not g.NUMERIC.search(tail) and not y.startswith('姓'):
            return head+'是'+y
    frames=list(VERB.finditer(x))
    if frames:
        last=frames[-1]
        old=x[last.end():]
        if (WORD.fullmatch(old) and len(old)<=5 and len(y)<=6 and not g.NUMERIC.search(old)
                and not GOAL.match(old) and not g.ROLE.search(old) and abs(len(old)-len(y))<=2
                and not old.startswith('个') and not g.GIVING.search(x)
                and last[0] not in ('找','通知','提醒','联系','叫')):
            return x[:last.end()]+y


def normalize(text):
    source=ATTACHED.sub(lambda m:m[1]+m['tag']+'，',text)
    source=re.sub(rf'{PAUSE}(?:{HES}|抱歉)?(?:也不对|这次说错了|我改口|再更正一次){PAUSE}', '，我说错了，',source)
    source=re.sub(rf'{PAUSE}{g.WAIT}(?:我看看|我翻翻|我查查){PAUSE}','，我说错了，',source)
    return source


def resolve(text):
    if not 5<=len(text)<=256 or not unambiguous(text):
        return text
    current=normalize(text)
    edited=0
    for _ in range(4):
        marker=SIGNAL.search(current)
        if not marker:
            break
        prefix=current[:marker.start()]
        right=current[marker.end():]
        left=BREAK.split(prefix)[-1].strip()
        said=BREAK.split(right,1)[0].strip()
        if not left or not said:
            return text
        start=scope(left)
        before=left[start:]
        if COND.search(right) or (COND.search(prefix) and not (start or '就' in before)):
            return text
        intro=INTRO.match(said)[0]
        offered=END.sub('',said[len(intro):].strip())
        tail=POST.search(offered)
        suffix=tail[0] if tail else ''
        after=offered.removesuffix(suffix)
        weak=bool(re.fullmatch(g.WAIT,marker['tag']) and not intro and not END.search(said))
        if (not after or not before or not offered or after.startswith('姓') or
                re.search(r'(?:拿|带|取|搬|送|提|放|接|拉)(?:上|下|回|过|进|出)(?:来|去)$',before)
                and not after.endswith(before[-2:]) or
                re.match(r'^(?:是|的|了|啦|么|吧|个|呢)$',after) or re.search(r'个[一-鿿]{1,4}吧$',before)):
            return text
        changed=align(before,after,weak)
        legacy=local.step(before,said,marker['tag'])
        if (not changed or legacy and not suffix and (
                (TIME.search(before) and TIME.match(after) and not after.endswith('的是'))
                or (COUNT.search(before) and not COUNT.search(after) and not g.NUMERIC.search(after))
                or local.previous.frame(before,after))):
            changed=legacy
            suffix=''
        if not changed:
            if not edited and not SIGNAL.search(right):
                return local.resolve(text)
            return text
        if (changed.endswith('吧') and suffix):
            changed=changed[:-1]
        if (g.PRONOUN.findall(changed)!=g.PRONOUN.findall(before) or changed==before or
                REPEATED.search(changed) and not REPEATED.search(before+after)):
            return text
        current=prefix[:prefix.rfind(left)]+left[:start]+changed+suffix+right[len(said):]
        edited+=1
    if not edited:
        return local.resolve(text)
    if (local.REPAIR.search(current) or g.CUE.search(current) or SIGNAL.search(current)
            or re.search(rf'{PAUSE}{HES}(?:还是|不如|再换|[一-鿿]{{1,5}}也没)',current)):
        return text
    current=re.sub(rf'^{HES}{PAUSE}(?=[一-鿿])','',current)
    current=re.sub(r'^(我|你|咱)\1(?=[一-鿿])',r'\1',current)
    current=re.sub(r'(?<=[一-鿿])，(?:嗯|呃|唔|那个)，(?=[一-鿿])','',current)
    return current


REPEATED=re.compile(r'(?:半[一-鿿]半|([一-鿿]{2,4})\1|([一-鿿])在\2)')


def revise(editor,text):
    out=resolve(text)
    if out!=text:
        return out,dict(explicitRevision=1)
    # An explicit-only request must not change an unrelated phrase.
    return text,dict(revisionDeferred=1)

