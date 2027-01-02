"""Re-score a possible copy of an adjacent or contrastive phrase.

The full transcript may favour a repeated word just because it has
already been said. Score the alternatives in a second, tightly aligned
local window, then check same-size occlusions on both sides. This test
never introduces words that did not occur in both whole alternative reads.
"""
import numpy as np
import re
from listen19 import moment

DANGEROUS=re.compile(
    r'改成|换成|纠正|我说错|打错|名字|重[复说]|记住|原样|不要动|强调|口号|就是要|连说|读两遍|故意|再说一次|'
    r'病历|医院|医生|手术|吃药|治疗|药物|药品|禁止|剂量|安全|交易|转账|付钱|地址|发货|订单|金额|'
    r'价格|合同|签字|出资|贷款|支付|收费|股权|密码|保密|(?:[0-9零〇一二三四五六七八九十两百千万亿]+)(?:元|块|万|亿|号|月|点|岁|周|日|倍)|[0-9〇零一二三四五六七八九十]{2,}年')
SAME=re.compile('^(?:这个|那个|这些|那些|就是|还有|然后|可能|可以|不能|没有|不是|如果|之前|以后|大家|别人|的确|真的|好像)$')


def kind(c):
    x=c.before
    if (not c.replacement or c.votes!=2 or x.count(c.old)<2 or c.old not in x[c.b:]
            or x.count(c.word) or not 2<=len(c.old)<=4 or len(c.word)<3
            or len(c.word)-len(c.old)>2 or c.a<5 or c.b+5>len(x)
            or not re.fullmatch('[一-鿿]+',x) or SAME.fullmatch(c.old)
            or DANGEROUS.search(x+c.word) or re.search('[不无未非别和或没]',c.word+c.old)):
        return
    if (x.startswith(c.old,c.b) and x.count(c.old)==2 and
            not c.word.endswith(c.old[0]) and c.old not in c.word):
        return 'duplicate'
    group=c.old+c.right
    if len(c.right)!=2 or x.count(group)!=2 or c.right in c.word:
        return
    start=x.find(group,c.b)
    if (start<c.b+4 or start>c.b+13 or x[c.a:c.a+len(group)]!=group or
            not re.search(r'并非|不(?:做|是|要|用|讲|去|走|再|搞|看|选|指|拍|买|放|喝|吃|住)|改|而非|换|放弃|取消|没有',x[c.b+2:start])):
        return
    return 'contrast'


def crop(track,pcm,c,lo,hi):
    left=max(1,c.a-10)
    right=min(len(c.before)-1,c.b+10)
    path=dict(track.hypotheses(c.before)[2])
    while left<c.a-3 and (left not in path or left-1 not in path):
        left+=1
    while right>c.b+3 and (right not in path or right-1 not in path):
        right-=1
    if left>=c.a-3 or right<=c.b+3:
        return
    def boundary(i):
        u,v=path[i-1],path[i]
        a,b=(moment(track.events[k]) for k in (u,v))
        if v!=u+1 or not 45<=(b-a)/16<=560:
            return
        return round((a+b)/32)
    start,stop=boundary(left),boundary(right)
    if (start is None or stop is None or stop*32>len(pcm) or
            start+1550>lo or stop-1550<hi or stop-start>11000):
        return
    end=right-len(c.before)
    return (bytes(6400)+pcm[start*32:stop*32]+bytes(6400),c.before[left:end],
            c.after[left:end],(lo+hi)//2-start+200)


def validate(scores,*,min_flanks=6):
    if (not scores or len(scores)!=4 or any(len(q)!=6 for q in scores[:3])
            or not 5<=min_flanks<=len(scores[3])<=6):
        return
    z=[np.asarray(v,'d')for v in scores]
    if not all(np.isfinite(q).all()for q in z):
        return
    return z[0],z[0]-z[1],z[2],z[3]


def verify(editor,models,track,pcm,c,lo,hi,aligned,votes,scores):
    k=kind(c)
    if (not k or votes['localConflicts'] or votes['leftVotes']<3 or
            aligned['phaseSupport']<4 or aligned['phoneScore']<2.8
            or not 310<=hi-lo<=1060):
        return
    basic=validate(scores)
    if not basic:
        return
    wins,delta,raw,side=basic
    if k=='duplicate':
        if (votes['alignedViews']<11 or votes['rightVotes']<3 or votes['leftVotes']<4
                or np.median(wins)<6. or min(wins)<1. or min(raw)<1. or min(delta)<1.
                or np.median(delta)<5. or np.median(side)<2. or np.sum(side>0)<4
                or aligned['phaseSupport']!=5 or aligned['phoneScore']<4.):
            return
        # Compare with a *single* surviving occurrence rather than repeatedly
        # rewarding the deletion of a stammer. This is an acoustic control.
        x,y=c.before,c.after
        neutral=x[:c.a]+x[c.b:]
        wave,center=pcm,(lo+hi)//2
    else:
        if (votes['alignedViews']<7 or votes['rightVotes']<1 or np.median(wins)<-2.
                or np.sum(wins>0)<2 or min(wins)<-10. or np.median(delta)<5.
                or np.median(side)<2. or np.sum(delta>2.)<4):
            return
        test=crop(track,pcm,c,lo,hi)
        if not test:
            return
        wave,x,y,center=test
        neutral=x
    if not 950<=center<=len(wave)//32-950:
        return
    # Leave space for both equal-width displacement controls even at
    # the slowest playback speed (580 / .913 < 650 ms).
    z=validate(editor.attribution(models,wave,x,y,center-290,center+290,phases=True,neutral=neutral))
    if not z:
        return
    gain,lift,raw,flanks=z
    if (np.median(gain)<2. or min(gain)<=.5 or min(raw)<=.5 or np.median(raw)<2.
            or min(lift)<10. or min(flanks)<5. or np.median(lift)<15. or np.median(flanks)<10.):
        return
    return dict(copyControl=k,cropWin=round(float(np.median(raw)),3),
                localizedDrop=round(float(np.median(lift)),3),localizedControl=round(float(np.median(flanks)),3))
