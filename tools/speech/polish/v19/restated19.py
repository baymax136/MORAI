"""Check that the last version explicitly covers the earlier arguments.

Only for the user-requested revision view. Do not infer the correction
from the category of a name, a price or an object. Both role models see
the original string. A question, report, permission or unsettled choice
must not be silently converted into an instruction.
"""
import re
import turnrules19 as tt
import dialogrule19 as dd
import reported19
import respect19
from literalspan19 import SURNAMES

THINK=re.compile(r'(?:我|让我|咱们|我们)(?:先|再)?(?:想一想|想想|想一下|想一会儿?|琢磨一下|考虑一下|考虑考虑)[啊嘛，,。 ]')
DELIBERATE=re.compile(r'(?:换|改|挑|选|拿|买|找|定|用|做|准备|要){1,2}(?:成|为|个|一个|一件|那|这)?.{0,22}(?:还是|或者|要不)')
DECISION=re.compile(r'确定了|就这么定|就定这个|最后决定|最终选择|确定选|决定好了')
PAUSE=r'[，,。][啊呀哎唉诶哦噢呃唔嗯那 ]{0,3}[，, ]?'
END=r'[。！!]?'


def uncertain(t):
    m=THINK.search(t)
    return bool(m and DELIBERATE.search(t,m.end()) and not DECISION.search(t,m.end()))


def role(plans,m,name,tag,threshold=.66):
    i,j=m.span(name)
    return all(tt.tight(a,i,j,tag,threshold) for a in plans)


def safe(t,initial):
    return (not tt.avoid(t,initial) and not tt.HISTORY.search(t) and
            not reported19.retain(t) and not respect19.EXACT.search(t))


# Two checks on the surname, plus the same given name verbatim.
SURNAME=re.compile(
    r'(?P<intro>(?:他|她|我)(?:的名字是|叫|名叫))(?P<old>['+SURNAMES+r'](?P<first>[一-鿿]{1,2}))'
    r'(?P<cue>'+PAUSE+r'我(?:刚刚?|刚才)?把姓(?:氏)?(?:报|说|写|念|读|记|讲)错了?[，,。])'
    r'(?P<family>姓(?P<new>['+SURNAMES+r']))[，,。](?P<full>(?P=new)(?P=first))(?P<end>'+END+r')')


def surname(t,plans):
    m=SURNAME.fullmatch(t)
    if (not m or m['new']==m['old'][0] or re.search(r'[是有对的我你他她不呢吗谁来在呀啊吧了姓叫没既名]',m['first'])
        or not role(plans,m,'old',tt.OUT,1) or not role(plans,m,'cue',tt.CUE,.75)
        or not role(plans,m,'family',tt.NEW,.5)):return
    return m['intro']+m['full']+m['end'],'confirmedSurname'


# An exact, retracted quantity is said once more together with an explicit
# return to the first version. All three quantities must share a unit.
COUNT=re.compile(
    r'(?P<action>(?:帮我|请|麻烦|咱们?|我|我们|给我|给我们)?(?:先|就)?'
    r'(?:准备|带|拿|留|备|搬|装|买|挑|选|找|取|带上|拿上|做|放|放上|借))'
    r'(?P<first>[一两二三四五六七八九十](?P<unit>[张套盒袋条件把双箱支份本包个卷只瓶台块]))'
    r'(?P<item>[一-鿿]{2,7})(?P<cue>'+PAUSE+r'(?:不对|错了|不是|我说错了|口误)[，,。](?:改成|要|应该是|是)?)'
    r'(?P<mid>[一两二三四五六七八九十](?P=unit))'
    r'(?P<return>'+PAUSE+r'(?:不用改了?|算了|不改了|不换了|不用换了?)[，,。](?:就|还是|还是要|还是用|改回|照)'
    r'(?:最初|原先|原来|开始|之前|刚才)的)(?P<last>(?P=first))'
    r'(?P<tail>(?:[，,。](?:全都|都|全|还|只)?(?:要|选|挑|拿|是|用|带|放)(?:同样|一样|同款|[一-鿿]{1,6}))?[吧啊呀]?'+END+r')')
RISK=re.compile(r'不|没|别|再|未|先|合计|一起|另|钱|付款|算|或者|同时|和|加|随后|条件|等|以后|还是|还要|改|取消|换|应该|问|只是|可能|单独|退|'
                r'借给|发给|之前|明天|昨天|谁|人|您|他|她|我们|他们|你|票|卡|药|银行|火|电|密码|钥匙|[零一两二三四五六七八九十百千万亿]')


def rollback(t,plans):
    m=COUNT.fullmatch(t)
    if not m or m['first']==m['mid'] or RISK.search(m['item']+m['tail']):return
    if m['first'][0]in '两二' and m['mid'][0]in '两二':return
    # A classifier at the edge of the second unit can start the return
    # marker a character early. Both must agree on the three digits and
    # the entire restored phrase, and one on the full middle quantity.
    if any(not role(plans,m,n,k,p) for n,k,p in (('first',tt.OUT,1),('last',tt.NEW,1),
                    ('cue',tt.CUE,.7),('return',tt.CUE,.7),('item',tt.TRAIL,.7))):return
    i,j=m.span('mid')
    if not all(tt.tight(a,i,j-1,tt.OUT,1)for a in plans) or not any(tt.tight(a,i,j,tt.OUT,1)for a in plans):return
    return t[:m.end('item')]+m['tail'],'returnToCount'


# The prohibition is explicitly transferred. Both items, the verb, the
# negative and the re-affirmation of the original item must survive.
NEGATION=re.compile(
    r'(?P<old>(?P<item>[一-鿿]{2,7})(?:不要|别)(?P<act>收|包|挂|带|搬|放|拿|留|装|洗|叠|摆|藏|拆|用|借|选|印|带走|打包|打印|放进|盖|铺)'
    r'(?P<rest>起来|出来|上去|下来|回去|出去|过去|过来|上|下|掉|开|好|走)?)'
    r'(?P<cue>'+PAUSE+r'(?:不是|不对|错了)[，,。]我(?:刚才|刚刚)?(?:把话)?(?:说|讲|弄)(?:错|岔|反|混)了?[，,。]是?)'
    r'(?P<new>(?:别|不要)(?P=act)(?P<other>[一-鿿]{2,7}))[，,。]'
    r'(?P=item)(?:还是|照样|照旧|仍然|仍旧)(?:要|得)?(?P=act)(?P=rest)[吧啊呀]?'+END)


def polarity(t,plans):
    m=NEGATION.fullmatch(t)
    if not m or any(RISK.search(w) for w in (m['item'],m['other'])):return
    if m['item'] in m['other'] or m['other'] in m['item']:return
    if not all(role(plans,m,name,k) for name,k in [('old',tt.OUT),('cue',tt.CUE),('new',tt.NEW)]):return
    return t[m.start('new'):],'movedNegative'


# A repeated participant is made more specific by inserting a kinship
# relation in a complete restart. The *same* numeric expression follows
# the participant twice. No amounts are computed or interpreted here.
KIN=re.compile(
    r'(?P<lead>(?:[哦啊哎呀唉哟呦，。！, ]{1,6})?(?:我|咱们|我们)(?:有一|有个|有一个|的一位|的一个|那位|认识一位|认识一个))'
    r'(?P<old>(?P<who>朋友|同事|同学|同乡|邻居|舍友|同桌|同伴|亲戚|队友)'
    r'(?P<fact>[一二两三四五六七八九十]{1,3}(?:块[一二三四五六七八九]|岁|年|月|个|次|天|周)))'
    r'(?P<cue>'+PAUSE+r'不(?:对|是)?[，,。])'
    r'(?P<new>(?P=who)(?:的)?(?:家里|家中|家那位|家)?的'
    r'(?:哥哥|姐姐|妹妹|弟弟|爸爸|妈妈|孩子|老人|女儿|儿子|父亲|母亲|外婆|外公|爷爷|奶奶|亲戚|亲人|朋友)(?P=fact))'
    r'(?P<tail>[一-鿿]{2,}[^？?]{3,65})')
NARRATION=re.compile('看到|见过|拍到|买到|买了|发现|听见|收到了|找到了|吃过|去过|去了|做了|碰到|参加过|得了|报名了|学了|结业了|毕业了|参加了')
MOVE=re.compile('别|还没|算了|不对|不是|没错|改成|改为|说错|刚才|打算|考虑|要不要|等等|等一下|我想|决定|要不|暂时|我说|最后|希望|'
                r'必须|想让|让他|让她|问|请|试试|您|得给|打算|让你|你|答应|收了|负责|借|钱|欠|又有|还有|一起|各自|每人|另外|而且|还要|同时|分别|二者')


def relative(t,plans,pending,existing=None):
    m=KIN.fullmatch(t)
    if not m or not NARRATION.search(m['tail']) or MOVE.search(m['tail']) or pending.search(t):return
    if t.count(m['fact'])!=2 or ('块'in m['fact'] and re.search('块|元|角|分|毛|币|费用|开销|款',m['tail'])):return
    # Exempt only the duplicated number from the usual risky-number ban.
    if not safe(t.replace(m['fact'],'数'),(t,{})):return
    if not role(plans,m,'old',tt.OUT,.85) or not role(plans,m,'cue',tt.CUE,.85):return
    i,j=m.span('new')
    if not all(tt.tight(p,i,i+len(m['who']),tt.NEW,1) for p in plans):return
    target=m['lead']+t[i:]
    # Both models must support the actor. A planner can stop at the
    # possessive before a repeated age, provided the entire tail was
    # already carried verbatim by the independent inherited decoder.
    if not (m['fact'].endswith('岁') and target==existing and any(tt.tight(a,i,j,tt.NEW,.95) for a in plans)):
        if not role(plans,m,'new',tt.NEW,.60):return
        # For prices, both argmax tags and a confident score on *every*
        # shared digit/unit are required. No numerical normalisation.
        for k in range(j-len(m['fact']),j):
            if not all(p.tags[k]==tt.NEW for p in plans) or max(p.confidence[k] for p in plans)<.88:return
    return target,'expandedRelative'


CROSS_NEGATIVE=re.compile(r'^(?:[一-鿿]{1,10})(?:别|不要)[一-鿿]{1,8}[，,。].{0,12}(?:说|讲|弄)(?:错|岔|反|混)了?[，,。]是?(?:别|不要)')
CROSS_KIN=re.compile(r'(?:有一|有个|我(?:们)?的|认识一个)(?:个|位)?'
                     r'(?P<actor>朋友|同事|同学|同乡|邻居|舍友|同桌|同伴|亲戚|队友)[一-鿿0-9]{1,7}'
                     +PAUSE+r'不(?:对|是)?[，,。](?P=actor)(?:的|家)')
CROSS_COUNT=re.compile(r'(?:不改了|不用改|不用换|不换了)[了啊，,。 ]{0,3}(?:还是|改回|用|照)(?:[一-鿿]{0,4})'
                       r'(?:最初|原先|原来|开始|之前|刚才)的[一二两三四五六七八九十百千万\d]')


def consider(editor,t,initial,pending):
    if (not isinstance(t,str) or not 10<=len(t)<=94 or
            not all(h in editor.heads.text for h in ('turn','dialog'))):return
    if any(v and 'fallback' in k.lower()for k,v in initial[1].items()):return
    conflict=any(p.search(t)for p in (CROSS_NEGATIVE,CROSS_KIN,CROSS_COUNT))
    defer=(t,dict(keepRecord=1,revisionDeferred=1,argumentConflict=1)) if conflict else None
    if not any(r.fullmatch(t)for r in (COUNT,KIN,SURNAME,NEGATION)):return defer
    if pending.search(t) or reported19.retain(t) or respect19.EXACT.search(t):return defer
    plans=tt.predict(editor,t),dd.predict(editor,t)
    if not all(a.score>.86 and a.minimum>.48 for a in plans):return defer
    proposal=None
    if all(a.mode==tt.DIRECT and a.score>.95 for a in plans):
        if safe(t,initial):
            proposal=surname(t,plans) or polarity(t,plans)
        if not proposal and not any(initial[1].get(k)for k in ('keepRecord','verbatim','disputedIntent','reported')):
            proposal=relative(t,plans,pending,existing=initial[0])
    elif (all(a.mode in (tt.DIRECT,tt.MULTIPLE) and a.minimum>.56 for a in plans)
          and initial[0]==t and set(initial[1])<={'revisionDeferred','keepRecord','disputedIntent'}
          and safe(t,(t,{}))):
        proposal=rollback(t,plans)
    if proposal:
        y,mode=proposal
        return tt.result(y,min(plans,key=lambda a:a.score),mode,dualPlan=1,dialogPlan=1,restated=1)
    return defer

