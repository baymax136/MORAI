"""Differential checks of bounded listening, manual insertions and correction scope."""
from pathlib import Path
import argparse
import sys
import random
import itertools
from types import SimpleNamespace
from collections import Counter

HERE=Path(__file__).resolve().parent
sys.path.append(str(HERE.parent/'release19'))
from field19 import save, fingerprint
import negative


def exercises():
    for verb in ('帮','陪','教','带'):
        for left,right in (('我','你'),('她','我'),('他','你')):
            yield left+verb+right+'找资料，不对，'+right+verb+left+'找资料'
    for a,b in (('小丁','小孔'),('小杜','小吴'),('我','你'),('小宋','我')):
        for verb,obj in (('开灯','关窗'),('打包','记笔记'),('划船','撑伞')):
            yield a+'负责'+verb+'，'+b+'负责'+obj+'。我说反了，'+b+verb+'，'+a+obj
    for a,b in (('周一','周二'),('周六','周日'),('礼拜二','礼拜三')):
        yield '我们'+a+'出门吧，不对，'+b+'出门吧'
        yield '我订一桌'+a+'的，换成两桌，日期说错了，是'+b+'的'
    for action in ('安排','放','送','上','用','拿'):
        yield '三号桌'+action+'苹果，六号桌'+action+'梨子，等一下，六号桌改'+action+'西瓜'
    yield from ('这项由星星队来做，不是，改由月亮队来做',
                '星期一排球，不对，星期五，我核对了日程，是星期三',
                '我约的时间是晚上八点，我刚看了通知，确实是晚上七点',
                '下午开短会，晚上开长会。记错了，短会改到中午，长会时间不变',
                '这个书架是放在靠左，呃，是放在靠右的格子里',
                '我们打算把，我们打算把相片放到相册里',
                '我想，我想请你喝杯咖啡',
                '最近我们买了几本，呃，买了几本新书',
                '给我一点比较不是，就是一点暖色的颜料',
                '他们先把，他们先把纸箱放下',
                '咱们能看到呃呃三四十张座位',
                '我们接到三四呃三四十封回信')


def refusals():
    for who in ('你','你们','咱们','我们','大家','我','她们'):
        for last in ('自己想办法','亲自去一趟','各自照顾家人','单独练一遍','一个人坐车','先按原来的办'):
            for marker in ('就','应该','还是'):
                first=who+marker
                yield 'adverb',first+'，'+first+last+'，我来联系。',{}
    for t in exercises():
        for first in ('这只是一个例子，','她说，','这是别人说的，','小谷说，','请逐字记录，','不要调整，','照着抄，',
                      '原文如下，','我要举例，','这是两个人的对话，','按原话来，','舞台上的台词是，','我听说，','这段故意重复，'):
            yield 'quote',first+t+'。',{}
        for last in ('待会儿还要跟人商量','没拿定主意','都不要了','只是举例','作为原话保留','这是两个人说的','刚说的都不算',
                     '两种情况都要记下来','前一句不许动','不是改口','题目是这个','这是复述','注意不要删掉停顿',
                     '分别记下来','有人刚才说了相反的话','这是台词','两次都要','有条件','我还得核实','方案还没敲定'):
            yield 'tail',t+'，'+last+'。',{}
        for k in ('manual','important','accepted','presence','overlap','hiddenSpeech','incompleteCheck',
                  'pairedReview','gapReview','clockReview','timeReview','humanReview','keepSpeaker'):
            yield 'blocked',t+'。',dict(audit={k:1})
        yield 'terms',t+'。',dict(terms=(t[:3],))
        yield 'pre',t+'。',dict(context='我说话就是习惯强调，要保留完整的意思。')
    for first in ('我觉得','我们准备','他认为','我认为','我们希望','我需要','我可以','我同意','大家准备','你想想','我想一想'):
        for extra in ('这个挺好','很有意思','不必多说','现在出发','非常重要','千万要记得','还得再问一次'):
            yield 'emphasis',first+'，'+first+extra+'。',{}
    for first in ('她让我去','我告诉她','他们喜欢','请转告','交给','他看到了','我经常问','我支持','我提醒','我怕'):
        for actor in ('他','他俩','他们','她们','大家'):
            yield 'recipient',first+actor+'，'+actor+'下午才回来。',{}
    for a in ('两个人','两个班','两个队','两个小组','两个部门'):
        yield 'plural',a+'分头准备，三号桌送茶，四号桌送水。',{}
    for a in ('你能把','我们先把','他们就','对方发了一个','每次都是','他们应该','我想','我觉得'):
        for b in ('是最重要的','这个词很绕','这几个字是我说的','是两个词','都要保留','就是重点','两次都算','还应该再来一次'):
            yield 'word',a+'，'+a+b+'。',{}


def scope():
    import lastpass19 as gate
    n=0
    fail=Counter()
    examples=[]
    for group,x,opts in refusals():
        def roles(choice):
            a,b=choice.old
            c,d=choice.new
            p=SimpleNamespace(groups=[(1,a,b),(2,b,c),(3,c,d)],mode=choice.modes[0],score=1.,minimum=1.)
            return [p,p]
        proposals=[*gate.slots(x),*gate.final_pass(x),*gate.restart(x)]
        plans=roles(proposals[0]) if proposals else []
        out,stats=gate.revise(None,x,(x,{}),plans=plans,**opts)
        n+=1
        if out!=x:
            fail[group]+=1
            if len(examples)<24:
                examples.append((group,x,out))
    return dict(n=n,failed=sum(fail.values()),groups=dict(fail),examples=examples)


def name_checks():
    import contrast19 as c
    n=0
    for prefix in ('','再请','🙂','刚看到','👨‍👩‍👧带我去','会议之后，'):
        for first,last in (('玉兰','摄影'),('春桃','日报'),('星空','文艺'),('红枫','展览')):
            a=first+last
            b=first+'校园'+last
            x=prefix+a
            hint=dict(shorter=a,longer=b,location=len(prefix.encode('utf-16-le'))//2)
            assert c.suggestion(x+'还要改吗？',hint)==hint
            n+=1
            for end in ('公司','有限公司','股份有限公司','分公司','集团','先生','主任','文化协会',
                        '工作室','商行','女士','老师','出版社','律师','研究所','咨询事务所','医院'):
                assert not c.suggestion(x+end+'到了。',hint)
                assert c.touched(x+end,prefix+b+end)
                n+=1
    for i in (-2,0,1,3,7,None,False,1.1):
        assert not c.suggestion('🌲蓝山画坊',dict(location=i,shorter='蓝山画坊',longer='蓝山创意画坊'))
        n+=1
    return n


def strong_word():
    import numpy as np
    from sourceword19 import stable, confirm
    from audio18 import clean
    from unwritten19 import possible
    intro='刚才聊过那个话题然后'
    suffix='找个地方继续聊聊'
    sample=intro+suffix
    j=len(intro)
    p=SimpleNamespace(index=j,before=j,after=j,left=2350,right=2700,word='我们')
    scores=np.array([[5.,2500.,.92,.95,1.,8.]]*6)
    assert stable(sample,sample,'我们',j,p,scores)
    total=1
    for clause in ('决定','不是','还没有','服用药品','确定日期','委托同事','交费付款','签订合同',
                   '由你安排','以后必须','当前紧急','要向领导汇报','打算退款','姓名隐私','征求同意',
                   '口令密码','承诺修改','有人说过','主管要求','直接引用','他承认了','根据处方',
                   '他们说','明确订单','这段台词','未经许可','把钱借给他','议案已经表决','费用增加',
                   '听你们的','请我来做','代理投票','接受我的建议','代理签字','缴纳定金','等待批准'):
        t=sample+'，'+clause+'。'
        assert not stable(t,clean(t),'我们',j,p,scores),clause
        total+=1
    for bad in ('他','你','你们','不要','他们','金额','必须','或许','我们俩','已经'):
        assert not stable(sample,sample,bad,j,p,scores)
        total+=1
    for who in ('我们','咱们'):
        for i in range(6):
            for feature,value in enumerate((.9,2700.,.2,.2,0,-2.)):
                tmp=scores.copy()
                tmp[i,feature]=value
                assert not stable(sample,sample,who,j,p,tmp)
                tmp[i,feature]=np.nan
                assert not stable(sample,sample,who,j,p,tmp)
                total+=2
    assert list(possible('我们准备走了','我们准备走了','我们准备走了'))==[]
    assert list(possible('今天我们去看电影','今天我们去看电影','今天我们去看电影吧'))==[]
    assert list(possible('老师问他会会不会唱歌','老师问他会不会会不会唱歌','老师问他会会不会唱歌'))==[(5,'repeat',False)]
    return total+3


def suffix():
    import rhotic19 as api
    n=0
    for pre in ('我觉得屋里','她说手里的','他们几个','家里头'):
        for post in ('也不热','也没变','都不困','都没有','未见起色','不冷','还不想'):
            x=pre+'一点'+post
            assert not api.spelling(x,x,len(pre)+2,len(pre)+2)
            n+=1
    assert api.spelling('我希望亮一点才好','我希望亮一点才好',6,6)
    return n+1


def manual():
    from choiceaudio19 import offer
    n=0
    text='我在想，然后试试，别着急。'
    a=dict(weakWord=1,acousticVotes=6,isolatedVotes=5,joinedVotes=6,
           manual=1,reviewMs=[20,300],listenFor='我们',position=5)
    hint=offer(text,text,a)
    assert hint and hint['sourceCue']=='然后试试' and hint['cueOffset']==2
    for change in [dict(position=-1),dict(position=40),dict(position=1),dict(accepted=1),dict(overlap=1),
                   dict(incompleteCheck=1),dict(weakWord=0),dict(acousticVotes=3),dict(joinedVotes=1),
                   dict(hiddenSpeech=1),dict(isolatedVotes=2),dict(presence=1),dict(manual=0),
                   dict(listenFor='不能'),dict(listenFor='六点'),dict(listenFor='他'),dict(listenFor='不要')]:
        assert not offer(text,text,{**a,**change})
        n+=1
    assert not offer(text,text+'。',a)
    return n+2


def secondary(n):
    import shorten19 as sh
    import residual19 as tail
    import wings19 as wing
    class Reader:
        def __init__(self,reads):
            self.reads=reads
        def decode(self,clip):
            return self.reads[clip[0]]
    rng=random.Random(721904)
    clips=[bytes([i])*rng.randrange(2,600)for i in range(12)]
    windows=list(enumerate(clips))
    votes=Counter()
    transcript='今天大家准备在公园散步'
    for _ in range(n):
        x=transcript
        kind=rng.choice(('head','mid','open','end'))
        j={'head':0,'mid':4,'open':2,'end':len(x)}[kind]
        word=rng.choice(('我们','咱们','他们','可能','需要','其实','应该','Alpha'))
        before=x[max(j-2,0):j]
        after=x[j:j+2]
        picks=(before+word,word+after,before+word+after)
        p=rng.random()
        views=[(base if rng.random()<p else rng.choice(('',word,*picks,'这个','呃',after,before+after,
                before+word+after,word+word,word+after)))for base in picks for _ in range(4)]
        reader=Reader(views)
        baseline=wing.supported(x,j,list(map(wing.compact,views)),kind)
        candidate=sh.wing_reads(reader,windows,{},x,j,kind)
        assert candidate==baseline,(kind,j,word,views,candidate,baseline)
        votes[kind]+=int(bool(candidate))
        choices=('','大家准备','准备在','公园散步','在公园','大家','我们在','没有','噢','准备在公园','大家准备在公园')
        frames=rng.choices(choices,k=8)
        heard=[x,x]if rng.random()<.85 else [x,x+'啊']
        proposal=sh.residual_reads(Reader(frames),clips[:8],x,heard,{})
        assert (proposal is None)==tail.coherent(x,heard,frames)
        if proposal is not None:assert proposal==frames
    assert n<1000 or min(votes.values())>0
    for values in itertools.product(('','解决问题','具体方式','比较清楚'),repeat=6):
        total=Counter(v for v in values if v)
        reduced=Counter()
        for i,t in enumerate(values):
            if not sh.can_win(reduced,len(values)-i,3):break
            if t:reduced[t]+=1
        assert [(v,t)for v,t in total.most_common()if t>=3]==[(v,t)for v,t in reduced.most_common()if t>=3]
    return dict(n=2*n+4**6,positive=dict(votes))


def bounds(n):
    """Compare each short-circuit proof to full scoring for arbitrary vote patterns."""
    import shorten19 as h
    import spot19 as spot
    import compression19 as compressed
    import rhotic19 as rhotic
    class Decoder:
        def __init__(self,reads):
            self.reads=reads
        def decode(self,x):
            return self.reads[x]
    rng=random.Random(714904)
    phrase='我到里边儿走一圈'
    s=SimpleNamespace(index=4,phrase='边儿走',result=phrase)
    choices=('',phrase,'我到里边走一圈','边儿走','边儿走我边儿走','到里边儿走','里边儿走一',
             '我到里边','我到里面走一圈','这里有噪声','我到里边走走一圈','我要去里边走一圈')
    for k in range(n):
        heard=rng.choices(choices,k=2)
        views=rng.choices(choices,k=8)
        gain=rng.choice(([1.1]*6,[2.]*6,[.3,.6,.8,1.,1.5]))
        answer=bool(rhotic.confirmed(s,heard,views))
        parts,count=h.corners(Decoder(views),s,heard,gain,range(8))
        if count<8 and answer:
            prefix,total=rhotic.confirmed(s,heard,views)
            assert h.median(gain)<1.5 and (min(gain)<.4 or total<5 or not prefix and total<6)
        if count==8:assert parts==views
        target='我到里边走一圈'
        j=rng.randrange(len(target)+1)
        vote=spot.dissent(target,j,heard,views)
        result=h.local_disagreement(Decoder(views),{},list(range(8)),target,j,heard)
        assert (result==(views,vote) if vote else not result)
        reads=rng.choices(('去了','想到了','想到','又想到了','我们想到了','是想到了','想到了就是想到了','你说的话','他想了一下'),k=12)
        expected=compressed.localized('想到','想到了',reads)
        probe=h.compression_reads(Decoder(reads),list(range(12)),None,'想到','想到了',{})
        assert probe==reads or not expected
        for shift in (0,-5,5):
            probe=h.compression_reads(Decoder(reads),list(range(12)),shift,'想到','想到了',{})
            if probe is None:
                assert (any('想到'in x for x in reads) if not shift else sum(x.count('想到')==1 for x in reads)<7)
    return n*6


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('model',type=Path)
    p.add_argument('file',type=Path)
    p.add_argument('--count',type=int,default=25000)
    args=p.parse_args()
    if not __debug__:raise RuntimeError('Use assertions')
    sys.path[:0]=[str(args.model),str(args.model/'model')]
    stats=scope()
    print(stats['n'],stats['failed'],stats['groups'],flush=True)
    save(args.file,stats)
    stats.update(manualChecks=manual(),suffix=suffix(),subject=strong_word(),names=name_checks(),secondary=secondary(args.count),bounds=bounds(args.count),digest=fingerprint(list(refusals())))
    save(args.file,stats)
    print(stats['manualChecks'],stats['bounds'])
    if stats['failed']:raise SystemExit(1)

