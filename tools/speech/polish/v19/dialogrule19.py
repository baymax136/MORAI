"""Narrow second-pass planner for interrupted, repeated noun phrases.

An edit is allowed only if the plan also admits a surface derivation.
Unlike free decoding, the candidate must contain each licensed argument
as a verbatim span of the input. Never run on ordinary dictation.
"""
import re
from turnspan19 import KEEP,OUT,CUE,NEW,REPEAT,DIRECT,MULTIPLE,IMPLICIT,SPACE
from turnrules19 import (safe,avoid,estimate,result,log_scores,tight,shared,held,
                         staged,link,PRONOUN,NEG,MOMENT,ORDINAL,DIGIT,PARTICLES)
from audio18 import clean
import numpy as np

STOP=re.compile(r'另一个|其中一个|你说|他说|她说|一边.{1,22}一边|另外|一起|另一边|各自|各有|各要|备选|要不然|还是算了|我刚才说过|先照着|'
                r'不同|有区别|都要|也要|都可以|都不是|也不会|对比|比一下|反而|对照|分别|不动|没错|换句话说|'
                r'不是不|可不可以改|别改|改改看|照[着抄录]|两个[都要]|第一个.{0,8}第二个|两者|都没|或者|'
                r'说得对|说的对|说得好|这两个|提出|主张|主要是|要是说|如果说|还有一个|[要决]定.{0,8}再说|'
                r'前面说|我说过|规定|证件|签字|要求|投票|决定权|费用|承诺|欠|房租|金额|剂量|医[生院]|密码|指令')
CLASSIFIER=r'(?:一个|一份|一套|一点儿?|一些|几份|几个|一张|一批|一把|一台|一[组项名位]|这种|这一类)'
SIMPLE_VERB=r'(?:写|发|找|做|拿|建|订|买|搭|租|设|制|请|画|选|开|支|办|换|设计|安排|拟|想|组织|准备|提供|敲定|打造|规划|制作|收集|申请|开设|考虑|选择|参加|联系|邀请)'
CLUE=r'(?:[，。][呃啊哎嗯哦诶]*[，。]?(?:就是|那么|然后|这个|那个)?(?:我|他|这)?(?:不是说|不是那个|说的不是|不是)|[嘛呐呀啊]?[，。](?:[诶哎呀啊哦，嗯呃]|不，|也不说，|应该|说的){0,8}不是说?)'
ASSERT=r'(?:[嘛呐呀啊]?[，。](?:是|就是|我是说|应该是|我说的是|我指的是|就是那个|是那个|是要)(?:这个|那个)?)'
CHOICE=re.compile(r'^(?:给|来|到|去|找|做|拿|用|准备|开|买|上|排|写|看|在|走|放|弄|带|参加|支|搭|建|说)')
BORROW=re.compile(r'^(?:作为|用作|当作|作为一个|作为一种|作为这个|当成|当做|拿来当|当成一个|作为[一份件项]*)')
MANY=re.compile(r'(?:[一二两三四五六七八九十]{1,3})(?:个|张|项|种|盒|份|家|组|名|支|级|段|条|种|批|台|次|个半)')
TIME=r'(?:[一二两三四五六七八九十0-9]{1,3})点(?:[零〇一二三四五六七八九十0-9]{1,3}分?|半)?'


def predict(editor,text):
    kinds,roles=log_scores(editor.score('dialog',text))
    mode=int(kinds.argmax())
    return estimate(text,mode,np.exp(kinds[mode]),roles.argmax(1).tolist(),np.exp(roles.max(1)))


def parts(text,plan):
    seq=[]
    start,end=0,len(text)
    for k,a,b in plan.groups:
        if k==KEEP and a==0:start=b
        elif k==KEEP and b==len(text):end=a
        else:seq.append((k,text[a:b]))
    return start,end,''.join('KOCLRZ'[k]for k,_ in seq),[s for _,s in seq]


def type_repeat(text,plan,pre,first,link1,second,link2,final,tail):
    if plan.mode!=REPEAT or plan.minimum<.78 or plan.score<.93 or not (re.fullmatch(CLUE,link1) and re.fullmatch(ASSERT,link2)):return
    if any(re.search(r'[也还的事想谁他你我她有让都不该将或并又才]',q)for q in [second]):return
    old=first.rstrip(PARTICLES)
    if not old.endswith(second) or not 2<=len(second)<=7 or second in tail or not 2<=len(final)<=15:return
    if NEG.search(old+final) or PRONOUN.search(old+final) or any(v in tail for v in ('而是','反而','还是说','比如说')):return
    if re.search(r'你说|他说|她说|有人说|别人|原本|要是|假如|举个|对不对|对错|不管|前面|之前说|想说什么|例子|不同的|另一个',pre):return
    if re.search('^[，。]?([也都还或不]?要不|但是|而是|不是|要么|也不|都要|对比|猜|难道|还有一个|不同)',tail):return
    residue=old[:-len(second)]
    if re.fullmatch(r'去|在|从|向|往|到|往那个|去那个|在那个|从那个|去那|在那|去这|在这',residue):
        if not re.match(r'(?:去|到|从|往|来|在|向)(?:那个|这个)?'+re.escape(second),final) or not CHOICE.match(final):return
        if '不'in pre[-4:]or '没'in pre[-4:]or not pre or final.startswith(old):return
        return result(pre+final+tail,plan,'relation')
    # A previous unbroken occurrence of a compound verb disallows a
    # split at its last character. Keep this task and the restated action.
    if (len(residue)>=3 and re.fullmatch('[一-鿿]'+CLASSIFIER,residue)
            and pre and len(pre)>=6 and pre[-1]+residue[0] in pre[:-1]
            and pre[-2]in '再又还要能先' and re.match(SIMPLE_VERB+CLASSIFIER,final)
            and len(final)>=5 and len(final)<=10 and pre[-1]+residue[0]not in final):
        return result(pre+residue[0]+'，'+final+tail,plan,'compoundVerb')
    if len(residue)<3 or not re.fullmatch(SIMPLE_VERB+CLASSIFIER,residue):return
    if not re.match(SIMPLE_VERB+CLASSIFIER,final):return
    if not pre or pre[-1]not in '他她你我您们要先能得需在想以愿意让请将会就备打算议该来定帮去给再':return
    if not re.search('说|指的是|就是',link2):return
    if len(final)<=3 or len(pre)<2 or re.match('.*(?:书|信|字|稿|话|页|名|歌|例子)上写',pre):return
    y=re.sub(r'([几一]个|一份|一些|几个|几份)\1',r'\1',final)
    return result(pre+y+tail,plan,'restart')


def repeated_type(text,plan,pre,first,mark,second,resume,final,tail):
    if plan.mode!=IMPLICIT or plan.minimum<.85 or not re.fullmatch('[，。](?:就是|那个|这个|呃|嗯)?',mark):return
    if not second.startswith(first) or not re.fullmatch('[，。](?:就是|那个|这个|呃|嗯)?',resume):return
    if not BORROW.fullmatch(first) or not BORROW.match(final):return
    a,b=shared(second,final)
    if not (2<=b<=4 and final[-b:]in ('给到','送给','给了','发给','授予','交给','奖励','颁给','赠给','分给','用来','用于','提供给')):return
    if not pre or pre[-1] in SPACE or len(pre)<3 or not tail or tail[0]in SPACE:return
    if any(v in first+second+final for v in '不没谁他她我你咱各还又另都再要第分别') or ORDINAL.search(second[len(first):]+final):return
    if len(second)<=len(first)+b+1 or len(final)<=b+3 :return
    if re.search('^会不会|^不是|^都|^也',tail):return
    return result(pre+final+tail,plan,'sharedPredicate')


def repeated_count(text,plan,pre,first,mark,last,tail):
    """An isolated conflicting number is deliberately never enough."""
    if plan.mode!=IMPLICIT or plan.minimum<.89 or plan.score<.97 or not re.fullmatch('[，。]',mark):return
    x,y=MANY.match(first),MANY.match(last)
    if not x or not y or x[0]==y[0] or x[0][-1]!=y[0][-1] or len(last)-len(y[0])not in (2,3,4,5):return
    if first!=x[0]+last or not pre or not re.match('^[，。]',tail):return
    if not re.search(r'(?:[，。]|然后|一共|总共|就是|大概|得有|最后|下来|共有|买了|应该是|就是这个|预计|差不多有|准备了|数量是)$',pre):return
    if re.search(r'[不或两有给到至跟与和各都正共约再新每也又]|单独|分别|本来',last[y.end():]):return
    if re.search(r'约|[到至第]|差不多|每人|各人|分别|按照|这种|最多|起码|大概|有的|或|要么',pre[-6:]):return
    # Only a separately spoken, countable list can support a correction
    # without a marker. The list is copied intact.
    n='一二三四五六七八九'.find(y[0][0])+1
    if y[0][0]=='两':n=2
    if n<3 or n>9 or len(y[0])!=2 or len(tail)>75:return
    items=tail.strip(SPACE)
    if re.search(r'分别是|包括|就是|第一个|一个是|有[几个]|比如说',items[:7]) is None:return
    names=[a for a in re.split(r'[，、,]|以及|和',items)if clean(a)]
    if len(names)!=n or len(set(names))!=n or any(len(v)>12 for v in names):return
    return result(pre+last+tail,plan,'enumeration')


def repeated_time(text,plan,pre,first,mark,last,tail):
    if plan.mode!=IMPLICIT or plan.minimum<.89 or not re.fullmatch('[，。](?:呃，|就是|啊，)?',mark):return
    if not re.fullmatch(TIME+r'[一-鿿]{3,8}',first):return
    q=re.fullmatch('('+TIME+')([一-鿿]{3,8})',first)
    if not q or not re.fullmatch(re.escape(q[1])+r'(?:到|至)'+TIME+r'(?:之间)?'+re.escape(q[2]),last):return
    if not re.search('以前|之后|之前|之后的|以后|的时候|当时',q[2]):return
    if NEG.search(first+last) or PRONOUN.search(first+last) or re.search('另外|只有|都是|第一个|本来|再说|两个时间|一边.{1,22}一边|各自|不要|别忘|不准|必须|禁止',text):return
    if not pre or '第'in pre[-4:] or '要是'in pre[-9:]:return
    return result(pre+last+tail,plan,'timeWindow')


def restarted_word(text,plan,pre,first,mark,verb,filler,broken,head,tail):
    if plan.mode!=IMPLICIT or plan.score<.94 or plan.minimum<.44 or not re.fullmatch('[，。]',mark):return
    if filler not in ('那个','这个')or not 1<=len(broken)<=3 or not 2<=len(head)<=4:return
    if broken[0]!=head[0] or (len(broken)>1 and broken==head):return
    v=re.fullmatch(r'([一-鿿])\1('+CLASSIFIER+r')'+re.escape(filler),first)
    if not v or not verb.endswith(v[2]) or len(verb)-len(v[2])not in (1,2):return
    if not pre or not pre.endswith(('要','去','请','需要','让','找','打算','计划','应该','能','会','准备','负责','先')):return
    if re.search('不|没|或|有的|还没|最初',pre[-6:])or NEG.search(first+verb+broken+head)or PRONOUN.search(first+verb+broken+head):return
    if not re.match('[一-鿿]',tail):return
    return result(pre+verb+head+tail,plan,'restartedWord')


def shared_object(text,plan):
    """A new predicate with the very same verbatim object after a disavowal."""
    if plan.mode!=DIRECT or plan.score<.94:return
    for m in re.finditer(r'(?P<v>[发做寄交取拿还领取退挂画送搬找写看签买给放拍改用传印贴拿开打洗换借订讲拆装])(?P<w>[一-鿿]{2,6})'
                         r'(?P<cue>不是那个，就是|，哦不，是|，呃不，应该是|，不是，是|，不对，应该是|不对，是|，不是我指的是)'
                         r'(?P<new>[发做寄交取拿还领取退挂画送搬找写看签买给放拍改用传印贴拿开打洗换借订讲拆装])(?:那个|这个|这些)?(?P=w)',text):
        if m['v']==m['new'] or NEG.search(m['w']) or PRONOUN.search(m['w']) or ORDINAL.search(m['w']):continue
        if m.start()==0 or not tight(plan,m.start(),m.end('w'),OUT):continue
        if not tight(plan,m.start('new'),m.start('new')+1,NEW)or not tight(plan,m.end()-len(m['w']),m.end(),NEW):continue
        if not tight(plan,m.start('cue'),m.end('cue'),CUE) or m['w'] in text[:m.start()]:continue
        if re.search('而是|要么|原本|先说|不对外|这次|两个|对比|另一个|不是说',text):continue
        after=text[m.end():]
        before=text[:m.start()]
        if re.search(r'没有|不|先|不要|有的|各|还没|另外|既|如果|假如',before[-5:]):continue
        if re.match(r'^(?:而是|和|也|都|却|但|不是|也不是|又|第二|另外)',after):continue
        if not re.search('的时候|的问题|之后|以前|之前|以后|要先|之前|这件事|的事|的那个|是吧',after[:8]):continue
        return result(before+m['new']+m['w']+after,plan,'sharedObject')


def relative(text,plan):
    # Adjacent duplicated prefix on two competing relative times. Require
    # a soft time unit and an actual restart, no ranges and no appointment.
    if plan.mode!=IMPLICIT or plan.score<.72:return
    if re.search(r'交付|出发|记下|计划|安排|订|开会|周[一二三四五六日末]|[之以][前后]|以前|大概|左右|周期|两次|分别|每[一次天周月]|到期|提前|迟到|天前(?!一阵|一段|一会)|几天',text):return
    for m in re.finditer(r'(?P<left>前[两三四一五]天|这[两三四一五]天|最近[两三四一五]天|前[两三四一五]个?月)(?P<right>前|这|最近)(?P<length>一阵子?|一段时间|一段日子|一会儿)',text):
        if not m['left'].startswith(m['right']) or m.start()>0 and text[m.start()-1] not in SPACE+'是在':continue
        if not tight(plan,m.start('right'),m.end(),NEW) or OUT not in plan.tags[m.start():m.end('left')]:continue
        if not re.match('有|我|不?有|还有|听说|看|记得|好像|他们|一个|那种|叫|在|感觉|我们',text[m.end():]):continue
        if re.search('说的是|不在|还是|或者|不是说|为什么|怎么|安排|天数|期间|意思是',text):continue
        return result(text[:m.start()]+text[m.start('right'):],plan,'relativeTime')


def choose(text,initial,base,plan):
    if initial[0]!=text or avoid(text,initial) or STOP.search(text) or plan.mode==0:return initial
    if plan.score<.72:return initial
    i,j,shape,v=parts(text,plan)
    pre=text[:i];tail=text[j:]
    chosen=None
    if shape=='OCOCL' and len(v)==5:
        chosen=type_repeat(text,plan,pre,*v,tail) or repeated_type(text,plan,pre,*v,tail)
    elif shape=='OCL':
        chosen=repeated_count(text,plan,pre,*v,tail) or repeated_time(text,plan,pre,*v,tail)
    elif shape=='OCLCOL':
        chosen=restarted_word(text,plan,pre,*v,tail)
    if not chosen:
        chosen=shared_object(text,plan) or relative(text,plan)
    if not chosen and plan.mode==MULTIPLE and base.mode in (DIRECT,MULTIPLE) and base.score>.7:
        chosen=staged(text,plan,initial)
    if not chosen and base.mode==DIRECT and base.score>.8 and base.minimum<.71 and plan.mode==DIRECT and plan.score>.93:
        from turnrules19 import recovered
        chosen=recovered(text,plan,initial)
    if not chosen:return initial
    y,meta=chosen
    if (not y or y==text or len(y)<5 or len(y)<len(text)*.33
        or any(v in y and v not in text for v in ('。。','，，','，。','。，','是是','的的','给给','了了','不不','就就','要要','那个那个','把，','和，','或者，','用，','用。','跟，','就。','在，','让，','与，','给，'))):return initial
    return y,dict(meta,dialogPlan=1)


def refine(editor,text,initial,base):
    if 'dialog'not in editor.heads.text or initial[0]!=text or avoid(text,initial):return initial
    if STOP.search(text) and not re.search(r'总共|一共|合计|总计',text):return initial
    plan=predict(editor,text)
    result=choose(text,initial,base,plan)
    if result[0]!=text:return result
    import downstream19
    return downstream19.verify(text,initial,base,plan) or result

