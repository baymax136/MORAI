"""Regression checks specific to the second 1.9 runtime.

The probes are constructed, not natural speech. Verify both single-message
and history-based rendering. Report separately from held-out metrics.
"""
import argparse
from collections import Counter
from pathlib import Path

from bench19 import start, runtime
from field19 import digest, fingerprint, save
from termcheck19 import apply

# The short strings in safeguards are intentionally ambiguous.
NEIGHBORS=(
    ('城市地下输水管道','城市管道'),('教室光线感应设备','教室设备'),
    ('学校田径比赛计划','学校计划'),('气象灾害预警系统','气象系统'),
    ('青年读书交流活动','青年活动'),('水下科学观察站','水下观察站'),
    ('足球比赛评审报告','足球报告'),('户外动物救助中心','户外中心'),
    ('天文观测记录仪','天文记录仪'),('产品包装宣传视频','产品视频'),
    ('校内智能广播平台','校内平台'),('声学模型评估工具','声学工具'))
SOURCE=(
    ('海洋探测装置','海洋探','电源正常吗'),
    ('月球探测器','月球探','电池够用吗'),
    ('露天电影院','露天电','周日开门吗'),
    ('手工编织教学视频','手工编','什么时候播放'),
    ('雨量监测设备','雨量监','电源接好了吗'),
    ('社区便民服务中心','社区便','今天开门吗'),
    ('城市轨道交通博物馆','城市轨','入口好找吗'),
    ('水下照明灯','水下照','电池还能用吗'),
    ('智能语音识别系统','智能语','是谁部署的'),
    ('焊接机器人','焊接机','什么时候检修'),
    ('食品加工设备','食品加','噪音大吗'),
    ('地质勘探报告','地质勘','封面是什么颜色'))
LOCKS=(
    '以下必须逐字照录。','这些是两件不同的东西。','请不要帮我补任何词。','禁止扩写。',
    '下一段是另一位老师说的。','我刚才念错了，前面那句作废。','保持原样，不要自动改字。',
    '接下来是简称。','不允许擅自改动。','原句保留，又不是一个东西。','不要把简称换成全称。',
    '以下是引用。','每一句都按原文记录。','不能补字。','有几种说法，分别记着。',
    '这是原话，不要加工。','是另一个部门的事。','刚才那说法我已经收回了。')
REPAIRS=(
    ('我给他一点多一点准备时间吧。','我给他多一点准备时间吧。'),
    ('你们招几到六到十岁的孩子吗？','你们招六到十岁的孩子吗？'),
    ('想给大家一点多一点活动空间。','想给大家多一点活动空间。'),
    ('年龄定在几到五到七岁可以吗？','年龄定在五到七岁可以吗？'),
    ('片尾用一段长笛独奏，把长笛改成竹笛，速度照旧。','片尾用一段竹笛独奏，速度照旧。'),
    ('封面写星辰日记，把星辰改成清晨，字距照旧。','封面写清晨日记，字距照旧。'),
    ('见面时间放到周三。诶，我周三要上课，改到周五吧，周五有空。','我周三要上课，见面时间改到周五吧，周五有空。'),
    ('海报往左挪，哦不，往右挪，等等，别挪了，保持原位。','海报别挪了，保持原位。'),
    ('给我带上绿茶和梨汁，梨汁不要了，换成橘汁，绿茶照旧要。','给我带上绿茶和橘汁，绿茶照旧要。'),
    ('门边有个蓝色的按钮，哦我看了下是白色的，就在左手边。','门边有个白色的按钮，就在左手边。'),
    ('下午六点六点钟以后吧。','下午六点钟以后吧。'),
    ('我们大概九个，五到九个人之间。','我们大概五到九个人之间。'))
UNCHANGED=(
    '去之前再给他一点，多一点时间都没有。','一次一点，多一点也放不下。','他念的是多一点，我念的是一点。',
    '上午我是给我自己做，下午我们就，我就和其他人一起做。','我给他一点点展示空间。','我不同意删掉这句话。',
    '你们就，你们就自己想办法，我来协调。','我们觉得可以，我觉得不行，意见不统一。',
    '我跟你说的不是时间，是场地。','我们俩，我们就，我就代表我自己。','他在问几到几岁可以入园。',
    '至少五周，最多七周，九周也行。','有些三到五岁，有些六到八岁。','几到几点算全天，几到几点算半天？',
    '大家原来的计划是周三，今天有人提议周六，还没定。','那是原来的蓝色的按钮，新的其实是红色的。',
    '原图用大提琴独奏，另一版把大提琴改成小提琴。','他先选正确，后面的人选错误，都要登记。',
    '把票改成明天的事先不要办。','无论是往后挪还是往前挪都得先确认。',
    '我说的是上午，小张问的是下午，两句都要写。','后面那版的场地改到周六，前面那版不要动。',
    '你是说他以后要来，不是我以后要来吧？','左边是红色的，右边是白色的，两个都要。')


def pairs():
    for noun,short in NEIGHBORS:
        left='我看见了'+noun+'。'
        right='请问'+short+'在哪里？'
        for lock in LOCKS:
            yield 'guard',left+lock,right
            yield 'guard',left,right+lock
        for x in (short+'老师今天在吗？',short+'公司的人到了。','项目叫'+short+'。',
                  short+'只是简称。','她买的是'+short+'。','我还想再买一个'+short+'。'):
            yield 'different',left,x
        alternative=short[:2]+'公共管理'+short[2:]
        yield 'dual',left+'还有'+alternative+'。',right
        yield 'dual',left+'我说的是另一处。',right
    for noun,short,question in SOURCE:
        left='刚才介绍了'+noun+'。'
        body=short+question+'？'
        for lock in LOCKS:
            yield 'clipped',lock+left,body
            yield 'clipped',left+lock,body
            yield 'clipped',left,body+lock
        for prefix in ('那位叫','这是另一种','这个人叫','请称他为','这是专用代号','我的外号是'):
            yield 'identifier',left,prefix+body
        yield 'different',left,short+'老师今天来吗？'
        yield 'different',left,'另一个品牌也叫'+short+'。'
        yield 'dual',left+'朋友还推荐了'+short+'索引表。',body
        yield 'intact',left,noun+question+'？'


def dialogs():
    for x in UNCHANGED:
        yield 'ordinary',x,x
    for x,y in REPAIRS:
        yield 'positive',x,y
        for veto in LOCKS[:1]+LOCKS[2:4]+LOCKS[6:7]+LOCKS[10:14]+(
                    '这里只是举例。','请把中间每次改口都记下来。','他说的原话如下。',
                    '这是照着例子念的。','请如实保留全部修改过程。','请完整记录口误。'):
            yield 'protected',veto+x,veto+x
            yield 'protected',x+veto,x+veto
        for fmt in ('我听到他说“{}”','两位顾客分别说了下面的话。{}','要是这样讲行吗？{}',
                    '我只是在引用。{}','记录员请保留两次更正。{}'):
            source=fmt.format(x)
            yield 'source',source,source


def main(args):
    e,_=start(args.model)
    from termreview19 import inspect
    from polish19 import revise
    import restatement19
    from textguard19 import NO_EDIT
    counts=Counter()
    issues=[]
    log=[]
    def issue(*t):
        issues.append(t)
        if len(issues)<=10:
            print('error',t[:3],flush=True)
    if args.suite in ('all','phrase'):
        for k,left,right in pairs():
            for mode,x,prior in (('within',left+right,''),('history',right,left)):
                value,info=e.analyze(x,context=prior)
                assert not any('fallback' in key.lower() and n for key,n in info.items())
                counts[k]+=1
                if value!=x:
                    issue(k,x,value,prior,info)
                hint=inspect(e,x,prior)
                if hint:
                    counts['hints']+=1
                    apply(x,prior,hint)
                    if (k in ('guard','clipped','dual','identifier') or
                            NO_EDIT.search(left+right) or
                            '老师' in right or '公司' in right or '姓' in right):
                        issue('veto',x,prior,hint)
                log.append((k,mode,left,right,value,hint))
                if len(log)%400==0:
                    print('phrase',len(log),len(issues))
        for noun,short,question in SOURCE:
            left='刚才介绍了'+noun+'。'
            right=short+question+'？'
            for context,x in ((left,right),('',left+right)):
                value,trace=e.analyze(x,context=context,terms=[short])
                if value!=x or inspect(e,x,context,(short,)):
                    issue('term',x,value,context,trace)
                log.append(('term',context,x,value))
                counts['term']+=1
    if args.suite in ('all','oral'):
        for k,x,y in dialogs():
            value,meta=revise(e,x)
            assert not any('fallback' in tag.lower() and v for tag,v in meta.items())
            counts[k]+=1
            if x!=value:
                counts[k+'Edited']+=1
                if value!=y:
                    issue(k,x,value,y,meta)
                else:
                    counts[k+'Exact']+=1
            log.append((k,x,y,value))
    out=dict(suite=args.suite,counts=counts,issues=issues,n=len(log),tests=digest(Path(__file__)),
             runtime=runtime(args.model),model=e.config['checkpoint'],paired=fingerprint(log))
    save(args.output,out)
    print('result',len(log),len(issues),dict(counts),flush=True)
    if args.require:
        assert not issues
        if args.suite in ('all','oral'):
            assert counts['positiveExact']>=5


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('Assertions required')
    cli=argparse.ArgumentParser(description=__doc__)
    cli.add_argument('model',type=Path)
    cli.add_argument('output',type=Path)
    cli.add_argument('--suite',choices=['all','oral','phrase'],default='all')
    cli.add_argument('--require',action='store_true')
    main(cli.parse_args())

