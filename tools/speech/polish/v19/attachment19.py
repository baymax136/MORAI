"""Verify an insertion at the join of two supplied speech blocks.

Do not infer where the recognizer split the waveform. The three intact
readings must all propose the same short addition at the same full stop.
Resolve a repeated noun only when a counterfactual removes the *second*
occurrence while leaving the first one intact.
"""
import re
from statistics import median
import numpy as np
from audio18 import clean,NOISE,CRITICAL,NAME_BEFORE,NAME_AFTER
import rejoin19 as joint
from bridge19 import risk
from phase19 import PHASES,ORIGINAL,audio_views
from relisten19 import mute
from listen19 import moment
from alignment19 import Event

BAD=re.compile(
    r'谁|[您它她他你我咱几每各]|应该|就是|可以|必须|得要|应当|照着|可能|确实|现在|已经|只有|然后|竟然|才是|还要|'
    r'好像|大概|没有|任何|其他|可是|条件|假设|或者|尽量|最好|全部|同时|马上|不论|肯定|有些|为何|名称|'
    r'地点|地名|同名|签名|密码|指令|人家|男生|女生|学校|公司|路口|公园|街道|司机|职务|年龄|'
    r'(^[和或也再就已想先曾能可该会要得在还常给用去让正请愿更只等都很从该过是]|[的么们吗哦啊吧呢了呢呀嘛哈呃]$)')
COMMAND=re.compile(
    r'逐句|逐字|保留|错了|修改|别改|命令|口令|错的|转述|原文|这样写|指的是|我是说|操作|输入|指定|设为|'
    r'提供给|我同意|照抄|批准|报价|价格调整|签字|签署|打开|关掉|关上|关闭|代付|交易|买入|卖出|停用|下单|'
    r'登录|复制|执行|取消|撤销|申请|请你|麻烦|带人|发给|帮我|通知|转给|要发|确认|决定|最好|预约|联系电话')
LIGHT=re.compile(r'一下|一起|一样|一般|一向|一边')
RESUME=re.compile(r'出来|进去|回来|起来|下来|上来|过去|上去|下去|过来')
LINK=re.compile(r'(?:这|那|这个|那个|关于|谈谈|聊聊|再说|讨论|研究|看看|处理|解决|有关|就是)$')


def category(text,g):
    i,w=g.index,g.word
    x=g.x
    a,b=x[:i],x[i:]
    if (g.broken or g.mixed or not 2<=len(w)<=5 or min(g.left,g.right)<1 or
            g.left+g.right<12 or min(len(a),len(b))<3 or
            not joint.permitted(text) or not joint.permitted(g.out) or
            COMMAND.search(x) or COMMAND.search(g.y) or BAD.search(w) or
            risk(x,g.y,i,i,w) or CRITICAL.findall(x)!=CRITICAL.findall(g.y) or
            joint.UNCERTAIN.search(w) or NAME_BEFORE.search(a[-6:]) or NAME_AFTER.match(b[:5]) or
            re.search(r'[0-9〇零一二三四五六七八九十两年月日几]',a[-1:]+b[:1]) or
            any(term in w for term in ('这些','那些','这样','那样','这儿','那儿','这个','那个'))):
        return
    if LIGHT.fullmatch(w) and min(g.left,g.right)>=4 and w not in x:
        return 'light'
    if joint.HOLD.search(w):
        return
    if w in x:
        # The same noun and at least two characters to its right have to
        # occur nearby. A second speaker or a repeated name remains manual.
        common=w+b[:2]
        if (a.count(common)==1 and x.count(w)==1 and len(w)<=4 and min(g.left,g.right)>=4
                and len(common)+1<=len(a)-a.index(common)<=16 and LINK.search(a) and
                not re.search(r'部门|机构|地区|姓名|名字|厂商|合同|单位|品牌|项目名|老师|主管|主任|[市县镇村区省院]',w)
                and not re.search(r'改|或|否|换|不|没|删|除|无|但是|而是|不是|要|别|前后|假如',a[a.index(common):])):
            return 'reprise'
        return
    if not g.caution and RESUME.fullmatch(w) and min(g.left,g.right)==1 and a.endswith(('不','得')):
        return 'result'
    if not g.caution and min(g.left,g.right)>=3:
        return 'word'


def local(parts,g,which):
    x,w,i=g.x,g.word,g.index
    if (len(parts)!=6 or any(NOISE.search(s) for s in parts)):
        return False
    z=[clean(s) for s in parts]
    def votes(n):
        return sum(x[i-n:i]+w+x[i:i+n] in line for line in z)
    if votes(1)<6 or votes(2)<(2 if which=='result' else 5):
        return False
    if which=='result':
        return all(s.count(w)==1 for s in z) and votes(3)>=2
    if which=='reprise':
        return votes(3)>=4 and sum(s.count(w+x[i:i+2])==2 for s in z)>=2
    return votes(3)>=4 and all(s.count(w)==1 for s in z)


def controls(g,which,readings):
    if len(readings)!=3 or not all(len(lines)==3 for lines in readings):
        return False
    if any(NOISE.search(s) for lines in readings for s in lines):
        return False
    center,left,right=([clean(s) for s in lines] for lines in readings)
    x,w,i=g.x,g.word,g.index
    if which=='reprise':
        # Remove only the second occurrence. All clips have to recover
        # the previously submitted join. The longer ones must *also*
        # keep the earlier, identical noun in the original position.
        via=x[i-1]+w+x[i:i+2]
        common=w+x[i:i+2]
        return (all(x[i-1:i+3] in s and via not in s for s in center)
                and sum(s.count(common)==1 and s.index(common)<s.index(x[i-1:i+3]) for s in center)>=2
                and all(common in s for s in left) and sum(s.count(common)==2 for s in left)>=2
                and all(x[i-1]+w in s for s in right)
                and sum(s.count(w)==2 and s.count(common)==1 for s in right)>=2)
    return (not any(w in line for line in center) and
            all(line.count(w)==1 for line in left+right) and
            sum(w+x[i] in s for s in left)>=2 and sum(x[i-1]+w in s for s in right)>=2)


def examine(editor,rec,raw,listener,text,heard,previous):
    proposals=list(joint.propose(text,heard))
    if len(proposals)!=1:
        return
    g=proposals[0]
    which=category(text,g)
    if not which:
        return
    t=listener(raw) if listener is not None else editor.acoustic(rec.models,raw)
    if getattr(t,'simultaneous',None) is None:
        return
    ms=len(raw)//32
    initial=joint.trace(t,g,ORIGINAL,ms)
    if not initial or not initial['match'] or initial['gain']<7 or initial['weak']<.50:
        return
    waves=list(audio_views(raw))
    if len(waves)!=len(PHASES):
        return
    shifted=editor.shifted(rec.models,waves)
    rows=[initial]+[joint.trace(tr,g,plan,ms) for tr,plan in zip(shifted,PHASES)]
    if len(rows)!=6 or any(not p or not p['match'] or p['edge']!=2 or
                            p['gain']<7. or p['weak']<.45 or p['q']<.7 for p in rows):
        return
    lo,hi=(int(median(p[k] for p in rows)) for k in ('start','end'))
    score=float(median(p['gain'] for p in rows))
    width=hi-lo
    active=[k for k in range(len(t.simultaneous)) if lo-180<=moment(Event(0,k,0.))//16<=hi+180]
    if (score<max(10.,3.5*len(g.word)) or any(abs(p['start']-lo)>115 or abs(p['end']-hi)>115 for p in rows)
            or not 180<=width<=720 or min(lo,ms-hi)<width+380 or not active or
            np.max(t.simultaneous[active,0])>.16):
        return
    if previous.get('manual'):
        a,b=previous.get('reviewMs',(0,0))
        if a>lo or b<hi:
            return
    def clips(pcm,n=None):
        return [rec.decode(c) for j,c in enumerate(joint.crop(pcm,lo,hi)) if n is None or j in n]
    if not local(clips(raw),g,which):
        return
    sets=[clips(mute(raw,lo+shift,hi+shift),(0,2,4)) for shift in (0,-width,width)]
    if not controls(g,which,sets):
        return
    return g.out,dict(review=1,detected=1,possibleMulti=1,agreement=3,
                      boundaryRead=1,multi=1,windows=previous.get('windows',0)+15,
                      reviewMs=[max(0,lo-320),min(ms,hi+320)],ctcGain=round(score,4),
                      boundaryVotes=6,localVotes=6,muteControls=6,verifiedJoin=1,
                      repeatedNoun=int(which=='reprise'),accepted=1,added=len(g.word))

