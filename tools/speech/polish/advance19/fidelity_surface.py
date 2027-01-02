"""Counterexamples for correction scope. No link to a blind evaluation corpus."""
from collections import Counter
from pathlib import Path
import argparse
import sys

from bench19 import runtime
from field19 import fingerprint, digest, save

# These are authored minimal pairs, including fragments which must stay
# verbatim. A preview can stay silent on a positive item. If it edits,
# the output must preserve every marked argument.
def examples():
    yield 'scope','做一张厚的卡片，哦不，薄的。','做一张薄的卡片。'
    yield 'scope','我想买蓝色的窗帘，不是，米色的，长度一样。','我想买米色的窗帘，长度一样。'
    yield 'scope','需要拿红色的帽子，不对，白色的。','需要拿白色的帽子。'
    yield 'decision','上课选物理，不对，最后选化学。','上课选化学。'
    yield 'decision','我看是六号，不对，七号，我查一下，确认是八号下午。','我查一下，确认是八号下午。'
    yield 'decision','计划去南门，不对，去东门。','计划去东门。'
    yield 'decision','先走南门，不是，北门，我记错了，走西门，带钥匙。','先走西门，带钥匙。'
    yield 'reversal','坐地铁，哦我说反了，别坐地铁，今天停运。','别坐地铁，今天停运。'
    yield 'reversal','穿凉鞋，我说反了，不要穿凉鞋，外面太冷。','不要穿凉鞋，外面太冷。'
    yield 'reversal','走山路，啊我说反了，别走山路。','别走山路。'
    yield 'reason','坐大巴车，算了，我们才五个人，还是叫两辆车。','我们才五个人，还是叫两辆车。'
    yield 'reason','先用电脑，算了，电脑坏了，还是用手机。','电脑坏了，还是用手机。'
    yield 'reason','先发短信。哎不，短信太慢了，还是打电话吧。','短信太慢了，还是打电话吧。'
    yield 'qualification','要求本科和以上，本科及以上的学历。','要求本科及以上的学历。'
    yield 'qualification','估计是四个小组左右，四到五个小组左右。','估计是四到五个小组左右。'
    yield 'qualification','大概有三位同事左右，三到四位同事左右。','大概有三到四位同事左右。'
    yield 'restart','给大家服务，提供给同学提供一个更好的交流平台。','给大家服务，给同学提供一个更好的交流平台。'
    yield 'restart','我们想，准备为同事准备一份小礼物。','我们想，为同事准备一份小礼物。'
    yield 'restart','他可能会，不怎么喜欢吃的，不不怎么喜欢吃辣椒。','他可能会，不怎么喜欢吃辣椒。'
    yield 'restart','哪种游戏能受学生，呃，吸引学生呢？','哪种游戏能吸引学生呢？'
    yield 'restart','我想把全部的社区，全部的社区代表的名单整理一下。','我想把全部的社区代表的名单整理一下。'
    yield 'restart','我想要拿一本笔，想要拿一本新的笔记本。','我想要拿一本新的笔记本。'
    yield 'restart','什么样的节目更能受观众，呃，打动观众呢？','什么样的节目更能打动观众呢？'
    yield 'restart','五天，五天四夜。','五天四夜。'
    yield 'role','我们早上，呃下午去一趟市场，上午还得开会。','我们下午去一趟市场，上午还得开会。'
    yield 'role','她觉得应该是研，研究生组织的。','她觉得应该是研究生组织的。'
    yield 'role','他们中心有些个子高的，不是说个子高的，就说个子跟我相仿的。','他们中心有些个子跟我相仿的。'


def holds():
    for _,x,_ in examples():
        for label,pattern in (
            ('verbatim','这句按原话记录，{}'),('quotation','引文是“{}”'),
            ('verbatim','{}这句别改，逐字保留。'),('list','{}这两个说法都要。'),
            ('record','请原样保留以下对话。{}'),('contrast','比较一下两种说法。{}'),
            ('uncertain','{}还没决定，只是举例。'),('uncertain','{}到底哪个对，我也不确定。'),
            ('report','老师说，{}'),('report','他说，{}她也同意。')):
            yield label,pattern.format(x)
    for n,m in (('二','三'),('三','四'),('四','六'),('十二','十三')):
        for group in ('家庭','学生','观众','志愿者','小组','演员'):
            size='个'+group+'左右'
            yield 'descending','一共大概有'+m+size+'，'+m+'到'+n+size+'。'
            for begin,end in (
                ('第一场','第二场'),('星期一','星期二'),('昨天','今天'),
                ('我带','他带'),('室内','室外'),('第一批','下一批')):
                yield 'split',begin+'大概是'+n+size+'，'+end+n+'到'+m+size+'。'
            yield 'range','不确定，大概是'+n+size+'，'+n+'到'+m+size+'，这是两次的人数。'
            yield 'range','上限大概是'+n+size+'，'+n+'到'+m+size+'是另一组。'
            yield 'range','举例来说，大概是'+n+size+'，'+n+'到'+m+size+'。'
    for first,second in (('上午','下午'),('早上','中午'),('下午','晚上')):
        for lead in ('我们','我','你们','咱们'):
            for distractor in ('分别','每天','各自','轮流','同时','先后'):
                yield 'activity',lead+first+'，啊'+second+'去现场'+distractor+'签到，'+first+'还得集合。'
    for noun in ('制图师','学生','读者','同事','老师'):
        for action in ('展示','介绍','准备','提供'):
            yield 'participant','把材料'+action+'给'+noun+'，'+action+'给大家。'
            yield 'participant','我负责'+action+'，给'+noun+action+'一个机会的是他。'
            yield 'participant','秘书需要'+action+'给'+noun+'，'+noun+action+'给家长。'
            yield 'participant','不要'+action+'给'+noun+action+'一个新的途径的那本书。'
            yield 'participant','我们为'+noun+action+'机会，也为他'+action+'一个好去处。'
    for stem in ('研究生','志愿者','委员会','摄影师','工程师','俱乐部'):
        word=stem[0]
        yield 'surname','他的姓是'+word+'，'+stem+'也是这个姓。'
        yield 'name','我叫'+word+'，'+stem+'安排了出行。'
        yield 'word','这个字是'+word+'，'+stem+'的第一个字。'
        yield 'word','先写的是'+word+'，'+stem+'是后半句。'
    for lead in ('公司','他们','我们','家长','孩子'):
        yield 'parallel',lead+'可以送个花，可以送个精美的花篮，两个都行。'
        yield 'parallel',lead+'可以送个球，可以送个足球，前者便宜。'
        yield 'parallel',lead+'可以要个大，可以要个大号的杯子，任选。'
        yield 'force',lead+'不想买的，不是不太想买手机。'
        yield 'force',lead+'觉得，不太想去的，不不太想去的人也都得去。'
        yield 'force',lead+'可能会，不愿意参加的，不不愿意参加活动，原话照录。'
        yield 'force',lead+'会，不太想用的，不不太想用手机，另一个例子也记下来。'
    for left,right in (('语音','视频'),('视频','电话'),('线上','线下')):
        for who in ('她','老师','我','同事'):
            yield 'explanation','我跟你'+left+'聊，不对，'+who+'说信号不好，改成'+right+'吧。'
            yield 'explanation','先跟'+who+left+'聊，然后改成'+right+'吧。'
    for what in ('合同','定金','发票','支票','剂量','税款','余款','货款'):
        for form in ('数一下有三张，不，六张，核对后再决定。','等我核实后才能换。','十个，不，十二个，退两个。'):
            yield 'sensitive',what+form
    for line in (
        '上午说的是走东门，不是，南门，我看错了，先走北门再走东门。','你觉得我觉得这样可以吗？',
        '我们想说的是红色的毛衣，不是，绿色的也有。','这段文字要原封不动，先拿我的，哎不，拿你的。',
        '两天，三天两夜。','三天，三天四夜。','三天，三天两夜。加起来一共六天。','两天，两天一夜。两趟都能安排。',
        '大概是两名学生左右，两到三名学生左右，说的是两种情况。','报名条件要求本科和以上，本科及以上的区别是什么？',
        '报名条件要求本科和以上，本科及以上的字眼都出现过。','他问我大专和以上，大专及以上的说法一样吗？',
        '我觉得我们可以受学生欢迎，呃，吸引学生注意。','什么样的游戏能受老师，呃，吸引学生呢？',
        '我听到活动可以受孩子，呃，吸引孩子的欢迎，同意吗？','我先走南门，不对，北门，啊，等你来决定。',
        '先用我的，等等，听他说完，还是你来决定。','我选小号，不，小号太紧，他要大号，我要中号。',
        '我看是五号，不，六号，我查一下，确认是七号再安排，没查到就不订。','他看是周二，不，周三，他确认以后再说。',
        '我看是星期二，不，星期三，我查一下，确认是星期四之前都可以。','我看是五号，不，六号，我查一下，确认是七号才行。',
        '请原样抄写。走南门，我说反了，别走南门。','走北门，哦我说反了，别走北门，这是他的话。',
        '租辆大巴，算了，咱们才五个人，还是叫两辆车吗？','我提醒他别去，哎我说反了，去也行。',
        '你坐地铁，我说反了，别坐地铁的是他。','她觉得我说反了，别穿那件。',
        '我们觉得还得商量，还是我们觉得先搁一下。','我们来讲讲过去，呃，我们现在出发的时候完全不一样了。',
        '他还要送个灯，可以送个大灯泡。','他过去坐高，呃，他出发的时候坐高铁。之前是这样。',
        '我先给他们送个礼，可以送个礼物，还得把名字写上。','他的话是我们乘坐高铁，她说的是地铁。',
        '给你看一个三个项目合在一起的表格。','我们需要，需要选一个，呃，两个人配合完成的游戏。',
        '周一说的可以参加，周二说的不能参加。','今年选本科和以上，本科及以上的原文以后再改。',
        '我觉得最好最好的方案就是不动。','一字一句记下来，他说不去，呃，改天去。'):
        yield 'edge',line

def run(a):
    if not __debug__:raise RuntimeError('Run without -O')
    sys.path[:0]=[str(a.root),str(a.root/'model')]
    import torch
    import polish19
    from phonetic13 import clean
    assert Path(polish19.__file__).resolve().is_relative_to(a.root.resolve())
    torch.set_num_threads(a.threads)
    e=polish19.Editor(a.root/'model',backend=a.device,threads=a.threads)
    e.warm()
    e.semantic.load()
    groups=Counter()
    bad=[]
    log=[]
    cases=[*examples(),*((g,x,x) for g,x in holds())]
    for j,(group,x,y) in enumerate(cases):
        got,info=polish19.revise(e,x)
        if any(v and 'fallback' in k.lower() for k,v in info.items()):
            raise AssertionError((group,x,info))
        positive=x!=y
        groups['allow' if positive else 'keep']+=1
        if got==x:
            groups['allowedUnchanged' if positive else 'keepIdentical']+=1
        elif got!=y and clean(got) in (clean(x),clean(y)):
            groups['allowFormatting' if positive else 'keepFormatting']+=1
        if clean(got)!=clean(x) and clean(got)!=clean(y):
            bad.append([group,x,y,got,info])
            if len(bad)<=8:print(group,x,'=>',got,info.get('planType'),flush=True)
        elif positive and got==y:
            groups['exact']+=1
        log.append((group,x,y,got))
        if (j+1)%200==0:print('checked',j+1,len(bad),flush=True)
    assert len({x for _,x,_ in cases})==len(cases)
    print('tested',len(cases),len(bad),dict(groups),flush=True)
    save(a.out,dict(runtime=runtime(a.root),script=digest(Path(__file__)),inputs=fingerprint(cases),
                    results=fingerprint(log),total=len(log),counts=groups,issues=bad,model=e.config['checkpoint']))
    if a.require:assert not bad and groups['exact']>=6


if __name__=='__main__':
    q=argparse.ArgumentParser(description=__doc__)
    q.add_argument('root',type=Path)
    q.add_argument('out',type=Path)
    q.add_argument('--device',choices=('cuda','cpu'),default='cuda')
    q.add_argument('--threads',type=int,default=3)
    q.add_argument('--require',action='store_true')
    run(q.parse_args())

