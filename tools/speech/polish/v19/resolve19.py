"""Local structural checks for the revision preview. Withhold an ambiguous splice."""
import re
from collections import Counter
from audio18 import clean
from spans19 import PUNCT,PARTICLES
from final18 import MEASURE

CUT=re.compile('[，,。；;！？?!\n]')
NOTICE=re.compile('通知|消息|确认|核对|照着|按|最新|表上|刚看|最后|最终|决定')
FILLERS='嗯唔呃哦呀噢欸哎诶啊哈'
CUE=rf'(?:[{FILLERS}\s]*)(?:不对|不|不是|算了|等等|换一下|改一下|等一下|说错了|我说错了|弄错了)'
ORDER=re.compile('颠倒|反了|说反|记反|指错|顺序|搞混|弄混|说错|口误|弄错|说岔')
LIMIT=re.compile('不|没|别|未|禁|勿|无|才|只能|如果|要是|只有|再也|还得|之前|以后|之后|可能|也许|打算|提前|同时|另外|顺便')
STAGE=re.compile('最后(?:给|帮|一共|选择|决定|定|改|确认|敲定|选|换|用|订|要|拿|交|送|去|买|还是)|最终|其实我要|我又改|一共得|我再改|又记错|我再更正')
ACTION='参加|办理|使用|预约|训练|签收|学习|准备|收拾|安排|打包|购买|归还|领|洗|看|学|接|开|讲|带|帮|做|找|喝|订|见|带|买|拔|拿|收|送|改|取|修|问|读|换|穿|交|坐|切|装|修|还|拆|浇|擦|拧|选|借|吃|抬|抄|放|挑|排|借|穿|打|办'
PREDICATE=re.compile('('+ACTION+')$')
PERIOD=re.compile('月|周|点|今天|明天|昨天|后天|前天|今年|明年|上次|下次|年初|年底|本次|上午|下午|晚上|早上|天|星期|礼拜|之前|之后|以后|以前')
NOT_OBJECT=re.compile(r'再|就|也|会|的话|一起|[的了在过个去来上着给向往和把自到时到才还等着吧呢吗]|完了|之后|之前|现在|时候|[零〇一二三四五六七八九百千万两\d]|然后|自己')
META=re.compile(r'我?刚才?|我?又|我?再|我?确认|确定|刚|清楚|忘|查|我?(?:说|讲|报|写|数|指|看|记|弄|算|念|读)(?:错|反|岔|混|串|快|颠倒)|嘴瓢|口误|打错')
LATE=re.compile(r'还是|不对|改口|再改|改为|换成|不行|算了|等等|等一?下|重说|突然|其实|我想起来|先别|我再想|先等')
WHY=re.compile('没人|有事|来不了|没来|不在|不方便|没空|没时间|太.{1,3}了|不够|不合适|赶不上|怕|休息|满了|停了|不吃|没位置|没开|不去|有课|有会|下雨|临时|迟到|不接|关门|有安排|要上班|堵车|有点|不喜欢|还要|也要|有约|不行了|没票|坏了|没了|卖完|请假|不舒服')
CLAIM=re.compile('今天|明天|昨天|这周|那天|家里|我|你|他|她|它|小[一-鿿]|阿[一-鿿]|没人|不在|自己|不行|不去|没来|没空|怕|太|还要|也要|不吃|去了|上班|出差|另外|临时|得先|孩子|飞机|下雨|有事')


def swap(old,new,link):
    """Two complete assignments, same entity/value inventory, reversed relation."""
    if not ORDER.search(link):
        return False
    source=CUT.split(old)
    out=CUT.split(new)
    if len(source)!=2 or len(out)!=2 or any(len(z)<3 for z in source+out):
        return False
    if LIMIT.search(old+new) or clean(old)==clean(new):
        return False
    if not all(any(z[:2]==q[:2] or z[-2:]==q[-2:] for q in out) for z in source):
        return False
    def core(x):
        return Counter(clean(x).replace('在','').replace('的',''))
    return core(old)==core(new) and Counter(clean(old))-Counter(clean(new)) in (Counter(),Counter('在'),Counter('的'))


def shared(old,new):
    """Copy an elided object only after a single repeated, unchanged predicate."""
    if len(old)>22 or len(new)<2 or CUT.search(old+new) or (
            LIMIT.findall(old)!=LIMIT.findall(new) or re.search('不|没|别|未|禁|勿|无',old+new)):
        return ''
    match=PREDICATE.search(new)
    if not match:
        return ''
    verb=match[1]
    if old.count(verb)!=1:
        return ''
    left,obj=old.split(verb)
    if (not 1<=len(obj)<=5 or obj in new or NOT_OBJECT.search(obj)
            or not left or len(verb)==1 and verb in '开打还放' and len(obj)>3):
        return ''
    if (left[:2]==new[:2] and len(left)>=2 or
            PERIOD.search(left) and PERIOD.search(new[:-len(verb)]) or
            len(left)>3 and left[-2:]==new[:-len(verb)][-2:]):
        return obj
    return ''


def before_after(old,new,link):
    """Keep a direct object when a 把 clause becomes a normal verb-object phrase."""
    m=re.fullmatch(r'(.{2,12})(之前|之后|以前|以后)把([一-鿿]{1,5})('+ACTION+r')了?',old)
    if not m or not ORDER.search(link) and '嘴瓢' not in link and '不对' not in link:
        return
    if NOT_OBJECT.search(m[3]) or LIMIT.search(m[1]+m[3]):
        return
    other={'之前':'之后','之后':'之前','以前':'以后','以后':'以前'}[m[2]]
    if new in (m[1]+other+'再'+m[4],m[1]+other+m[4]):
        return new+m[3]


def trailing_choice(intro,old,move,link,new,tail):
    """A supplied reason is content. Only move a short, delimited reason with a clear repair."""
    match=re.search(r'[,，。；;]('+CUE+r')$',old)
    if not match and link.strip(PUNCT).startswith(('最终','最后')):
        chain=CUT.split(old)
        if (len(chain)==3 and re.fullmatch(CUE,chain[1]) and len(new)>=4 and
                chain[0][:2]==chain[2][:2]==new[:2] and
                not LIMIT.search(chain[0]+chain[2]+new) and not MEASURE.search(old+new)):
            old=old[:len(chain[0])+1+len(chain[1])]
            match=re.search(r'[,，。；;]('+CUE+r')$',old)
    if (not match or not move or move[0] not in PUNCT or not link or link[0] not in PUNCT or
            not re.fullmatch(r'(?:还是|就|那就|改成|换成|改为|最终|最后|最后还是)?',link.strip(PUNCT))):
        return
    old=old[:match.start()]
    reason=re.sub(r'^(?:等会儿?|等一下|等等|噢|哎呀|呃)','',move.strip(PUNCT))
    if not (3<=len(reason)<=14 and WHY.search(reason) and CLAIM.search(reason) and
            not CUT.search(reason+new) and not LATE.search(reason) and 2<=len(new)<=14):
        return
    if re.search('不|没|别|如果|要是|只有|否则|一定|才|再说|之后|以后',old+new) or CUT.search(old):
        return
    # Both alternatives need the same predicate/recipient frame.
    if not (old[:2]==new[:2] or re.search('给|递到|送到|交到|寄到|送去|借给|还给',old)
            and re.search('给|递到|送到|交到|寄到|送去|借给|还给',new)):
        return
    if not tail or tail[0] in PUNCT+'吧呢啊':
        suffix=tail[:len(tail)-len(tail.lstrip('吧呢啊'))]
        tail=tail[len(suffix):]
        frame=link.strip(PUNCT)
        if frame=='还是' and intro.endswith('你就'):
            intro=intro[:-2]
        if frame not in ('还是','就','那就'):
            frame=''
        return intro+frame+new+suffix+'，'+reason+tail


def quantities(intro,old,link,new,move):
    """Check dimensions and distinguish repeated units from a changed value."""
    if not MEASURE.fullmatch(old) or move or not intro:
        return
    m=re.fullmatch(r'每([一-鿿])(?:需要|要|用|放|装|有|含|加|分|配|给|发|拿|领|带|订|住|坐)',intro[-3:])
    if m and new.endswith('一'+m[1]) and MEASURE.fullmatch(new[:-2]) and '对不起' in link:
        return new[:-2]


def complete(intro,old,new):
    """Prevent an obsolete time adverb from qualifying the replacement."""
    if not intro.endswith('趁') or not new.endswith('再去'):
        return
    m=re.fullmatch(r'([一-鿿]{2,4})(?:之前|以前|前)去((?:找|借|订|拿|问|见|买|上|接|拜访|看|探望)[一-鿿]{1,4})',old)
    if m and m[1] in new and m[2] not in new and not LIMIT.search(m[2]):
        return intro[:-1]+new+m[2]


def cuts_verb(prefix,old,new):
    # If closely competing paths differ solely in a shared predicate, favour the longer prefix.
    if old.startswith('过来') and new.startswith('来') and old[1:3]==new[:2]:
        return True
    verb=re.match(r'^(?:印|填|写|选|做|加|调|剪|定|约|装|买|带|取|抢|拿|叫|找|点|穿|预订|上交|送到|约在|放在|写上)',old)
    if verb and len(old)>=3 and not new.startswith(verb[0]):
        a=old[len(verb[0]):]
        if (len(a)==len(new) and len(a)>2 and a[1:]==new[1:] or
                a[0:1] in ('上','下','前','后') and new[0:1] in ('上','下','前','后') and a[1:]==new[1:]):
            return True
    if prefix.endswith('去') and new.endswith('去') and '去' not in old and new.endswith('再去'):
        return True
    return False


def unsafe(intro,old,move,link,new,tail):
    """Check both joins and modifiers left dangling in unchanged text."""
    if cuts_verb(intro,old,new):
        return True
    if STAGE.search(tail[:50]) or '还没' in link or re.search(r'可能|也许|还得|先别|万一|下一次|既然|以后再',link):
        return True
    if (re.search('才|就',new) and re.search(r'要是|如果|只有|除非|一旦|否则|只要',intro[-18:])
            and not re.search('才|就',old) and not CUT.search(intro[-4:])):
        return True
    if ('把' in intro[-10:] and re.search(r'第[一二三四五六七八九十百\d]+[一-鿿]$',intro)
            and re.search(r'第[一二三四五六七八九十百\d]+',new)):
        return True
    if move:
        if (move.startswith('的') and new.endswith('的') or
                re.match(r'(?:的|着|了|接|送|带|拿|借|见|给|换|找|告诉|去|从|向|在)',move) and
                move[0] in new[-4:] and move[0] not in old[-4:]):
            return True
        if re.search('动身|出发|离开|出门|回去|回家|走了',move) and re.search('走|去|动身|出发|离开|出门|回去|回家',new):
            return True
    if re.search(r'[一-鿿]的[一-鿿]{1,4}$',new) and move.startswith('的') and not old.endswith('的'):
        return True
    if re.search('没坏|不对劲|不一定|那两个都|都要|都得|不同意|别改|是否|不管|他觉得|她觉得|他说|她说|答应|建议',link):
        return True
    if re.search(r'(?:自|从|比|跟|把|放|向|让|对|过完|在|叫)$',intro) and new.startswith(('换成','给我','拿到','应该','只有','算了')):
        return True
    if intro.endswith(('向','把','被','让','和','跟','叫')) and new[:1] in '把从跟被向让和':
        return True
    if move and intro.endswith('把') and old.endswith('的')!=new.endswith('的'):
        return True
    if re.search('那家|这家|那个|这个|是叫|我记得',move) and CUT.search(move):
        return True
    if re.search(r'说完|有时间|好像|还是说|要不然|算了不|没了|过一会|跟他|跟她',link):
        return True
    if WHY.search(link) and CLAIM.search(link):
        return True
    if re.search(r'(?:[上中下内外里前后左右]|底下|上面|下边|这边|那边|过完)$',intro) and new.endswith(old) and len(new)>len(old):
        return True
    if re.search(r'(?:周|星期|礼拜|第|每)$',intro) and MEASURE.match(new) and MEASURE.match(old):
        return True
    if link.count('，')>=3 and (WHY.search(link) or re.search(r'找我|怕|才是|也不吃|不吃|帮他|帮她|没来|不想',link)):
        return True
    return False


def qualifier(link):
    # Modifiers of the measurement are not part of the correction cue.
    m=re.match(r'^[，,。；;]((?:算上|包含|带上|包括|不含|连同|算在|一并算|带着)[一-鿿]{1,8}的)[，,。；;]',link)
    return m[1] if m else ''


def decorate(intro,old,move,link,new,tail):
    # Preserve a stated decision criterion and the certainty of an explicit confirmation.
    basis=re.search(r'(按(?:照)?[一-鿿]{1,5})$',link)
    if basis and old[:1]==new[:1] and new[:1] in '写填选放印送拿交留用调' and not LIMIT.search(basis[1]):
        if not basis[1].endswith(('是','的','为','用','改','写','新')):
            new=basis[1]+new
    if intro.endswith('就') and link.endswith('改') and old[:1]==new[:1] and NOTICE.search(link):
        intro=intro[:-1]+'改'
    if intro and intro[-1] in '选用拿挑留改订买' and link.endswith('确定'+intro[-1:]):
        op=intro[-1]
        intro=intro[:-1]+'确定'+op
    if intro.endswith(('排在','定在','约在','安排在')) and link.endswith('改到') and PERIOD.search(old+new):
        intro=re.sub(r'(?:排在|定在|约在|安排在)$','改到',intro)
    if re.search('(?:如果|要是).{1,14}[，,]就$',intro) and new.startswith('先') and '不对' in link:
        intro=intro[:-1]
    if intro.endswith('把') and old.endswith('的') and move.startswith('的'):
        return
    aside=qualifier(link)
    if aside:
        if not MEASURE.fullmatch(old) or not MEASURE.fullmatch(new) or move or aside in tail:
            return
        new+='，'+aside
    if '按' in link and link.endswith('用') and MEASURE.search(new):
        return
    return intro+new+move+tail


def legacy(text,out):
    """Reject a legacy output that fused two objects. Retain a complete resultative complement."""
    if out==text:
        return
    if re.search('拿错|取错|带错|送错|找错|买错',text):
        m=re.fullmatch(r'(.{0,38}把(?:这|那)?[一-鿿]{0,3}?)(?:[，,][呃啊嗯唔哦][，,])?([一-鿿]{2,5})(拿|取|带|找|送)(过来|下来|回来|上来|过去|下去|来|走)[，,。][哎呀哦啊嗯]*\3错了[，,]\3([一-鿿]{2,5})([，,。；;].*|)',text)
        if m and len(m[2])==len(m[5]) and m[2][-1]==m[5][-1] and not LIMIT.search(m[2]+m[5]):
            return m[1]+m[5]+m[3]+m[4]+m[6]
        if re.search(r'([一-鿿]{1,3})(拿|取|带|送|找)([一-鿿]{1,4})[，。；;,.]?',out):
            return
    for m in re.finditer(r'(做|印|调|涂|改|装|换|变|搭|裁|配)成([一-鿿]{2,6})[，,。；;]',text):
        frame=text[:m.start()]+m[1]
        if (out.startswith(frame) and out[len(frame):] and out[len(frame)]!='成'
                and re.search('改成|换成',text[m.end():]) and '成'+out[len(frame):len(frame)+2] in text[m.end():]):
            return frame+'成'+out[len(frame):]
    return out


def cleanup(text,answer):
    """Delete only isolated metalinguistic cues from a successful repair preview."""
    if answer==text:
        return text
    out=answer
    out=re.sub('^(?:我跟你|我跟大家|我再|我来)(?:说|讲)一下[啊哈呀]?[，,]','',out)
    out=re.sub('^我记得(?=.{2,12}是)','',out) if re.search('记岔了|记错了|记反了',text) else out
    out=re.sub(r'^(我?先?把)[，,]把',r'\1',out)
    if re.search('口误|弄错|说反|说串|念错|搞错|嘴瓢|说错|说成.{1,7}了|说岔',text):
        out=re.sub(r'^(?:那个|呃|嗯)[，,](?=[一-鿿]{3})','',out)
        out=re.sub(r'才对(?=[，,。；;]|$)','',out)
    out=re.sub(r'([，,])我(?:刚才?)?把[一-鿿]{1,6}(?:和|跟)[一-鿿]{1,6}(?:说反|弄反|搞混|弄混|记混)了(?=[，,。；;]|$)','',out)
    out=re.sub(r'就定这(?:天|个|样)(?=[，,。；;]|$)','',out)
    return out if out.strip() else answer
