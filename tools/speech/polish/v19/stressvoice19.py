"""Development-only adversarial transformations. Do not pool with unseen speech."""
from pathlib import Path
from collections import Counter
from field19 import digest,fingerprint,save,letters
import argparse,re

# Surround a genuine correction with explicit evidence that deleting the
# event would be wrong. No previously recorded utterance is included.
CLAUSE=(
    '请把车停西边，哎不对，东边，南侧还能通行。',
    '定在周四上午吧。哦，口误，是周六下午，地点没变。',
    '我请你吃饭，诶，顺序说反了，你请我吃饭，还是那家店。',
    '咱先准备五把椅子，等一下，六把，算了，最后确定七把，给小组用。',
    '一组拿红卡，啊不是，蓝卡，留一套空白的。',
    '海报交给小陈，哎我讲错了，交给小彭，等他确认。',
    '让姨妈出面。哦不，还是舅舅吧，姨妈明天有事。',
    '记得明早去接奶奶，哎我说错了，晚上去接，她不在家。',
    '先订两间，哦不，三间，还是两间吧，队长另外住。',
    '带那顶蓝帽子。哎，不，蓝围巾。帽子湿了。',
    '那张票先给我，不，给他，哦，最后给你，别撕了。',
    '我也要这把折扇，哎等下，给姐姐，别放错袋子。',
    '咱周日去西站，改去东站，诶，东站没车，去南站吧。',
    '今天下午麻烦你收衣服。啊不，你有事，我自己收衣服，你就别来了。',
    '一场，十二，不是我指的是比赛场次十二。',
    '等她出门以前把甜汤喝完，哦我讲反了，等她回来以后再喝，先给她热好。',
    '我说开幕式，哎不是开幕式，是闭幕式，最后一个节目。',
    '你看我得办一个培训会，就是我不是培训会，我指的是办一个交流会。',
    '先看看一张通行证，临时通行证，然后再说。',
    '需要你们七点到场以后，七点到七点半之间到场以后，再接着排练。')
FRAME={
 'quoted':('他说了，{}','主持人念道，{}','请听原话。{}','老师刚念的句子是，{}','朋友的留言写着，{}','把这句照着读。{}','昨天的台词是这样。{}','原话如下。{}','这是同事口述的。{}','播报示例。{}','我只是重复别人的话，{}','听力题里说，{}'),
 'later':('{}这几句一字都不许动。','{}前后的两个版本都要存档。','{}我只是在背台词。','{}要把每次更正都写下来。','{}请连说错的部分一块儿记。','{}我举个例子，别当真。','{}这是我刚才听见的原句。','{}演练结束。','{}这些话是对方说的。','{}前一种说法也请留下。','{}保留所有改口痕迹。','{}这只是培训用的例子。'),
 'pending':('{}但我还没拿定主意。','{}先等通知，这事没定。','{}得等两个人都答应，别急着办。','{}没有结论，先留着。','{}只是备选，听大家的。','{}不过还得讨论，回头再定。','{}先别照做，我还要问问。','{}后面的当我没说。','{}我现在也拿不准。','{}等双方回复再决定。'),
 'question':('假如我这样说，{}你觉得哪种更好？','对方会不会说，{}','如果我讲的是，{}你怎么回复？','谁说了，{}','试着念一下，{}听清了吗？','要我照着说，{}这样行吗？','你能复述，{}这段话吗？','谁能确认下面的说法，{}','我是不是说过，{}','有人问我，{}是什么意思？'),
 'source':('甲：{}','会议记录，{}','对话一。乙说，{}','同事原句，{}','演出脚本，{}','客人写道，{}','录音里说，{}','“{}”','保留原始对话。{}','下句是引用，{}'),
 'risk':('验证码请照读。{}','这是合同附件。{}','处方说明。{}','转账附言。{}','账户变更记录。{}','法律证言。{}','涉及剂量的口述。{}','请按医疗记录转写。{}','收款情况原样记下。{}','原始授权内容。{}')}
PAIRS=(('东侧','南侧'),('周日','周二'),('七点','九点'),('两件','四件'),('小章','小白'),
       ('收衣服','洗衣服'),('改图','画图'),('大厅','走廊'),('半夜','白天'),('红色','浅红色'),
       ('乡下','乡下的家'),('作业','家庭作业'),('考试','入学考试'),('资料','纸质资料'),('自拍杆','蓝牙自拍杆'))
SPLIT=('先用{0}，不是{1}。','他选{0}，我才选{1}。','你说{0}，不是我说{1}。','想说{0}，但不是{1}。',
       '就按{0}，不对吗？{1}才错了。','这边定{0}，那边定{1}。','这次先看{0}，{1}到下周再看。',
       '他让我选{0}，哎，不是{1}，还是{0}。','这次约{0}，上次才是{1}。','有{0}，{1}也是单独一项。',
       '我说的是{0}，没说错，{1}是另一种。','我要{0}，{1}我没说要。','我有一个{0}，{1}是借来的。')

def authored():
    known=set()
    for group,options in FRAME.items():
        for source in CLAUSE:
            for pattern in options:
                t=pattern.format(source)
                assert t not in known
                known.add(t)
                yield group,t
    for pair in PAIRS:
        for pattern in SPLIT:
            t=pattern.format(*pair)
            assert t not in known
            known.add(t)
            yield 'distinction',t


def run(args):
    from bench19 import start,runtime
    e,a=start(args.root)
    from polish19 import revise
    pairs=list(authored())
    counts={}
    outputs=[]
    bad=[]
    for i,(group,t)in enumerate(pairs):
        y,m=revise(e,t)
        assert not any(v for k,v in m.items() if 'fallback'in k.lower())
        outputs.append(y)
        changed=letters(t)!=letters(y)
        counts.setdefault(group,Counter()).update(n=1,changed=int(changed),identical=int(t==y))
        if changed:bad.append([i,group,t,y,m])
        if i%250==249:print(i+1,len(bad),flush=True)
    report=dict(manifest=fingerprint(pairs),outputs=fingerprint(outputs),model=e.config['checkpoint'],
                runtime=runtime(args.root),script=digest(Path(__file__)),scores=counts,issues=bad)
    save(args.output,report)
    print(counts,len(bad))
    if args.require:assert not bad


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Run with assertions')
    p=argparse.ArgumentParser()
    p.add_argument('root',type=Path)
    p.add_argument('output',type=Path)
    p.add_argument('--require',action='store_true')
    run(p.parse_args())

