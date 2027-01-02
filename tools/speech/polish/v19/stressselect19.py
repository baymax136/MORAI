"""Reversible-cleanup guards for optional readable preview.

All comparisons are against the exact input, including punctuation.
The controls test both the preceding context and a later scope change.
They do not replace the reference or listening comparisons.
"""
import argparse,random,re
from collections import Counter
from pathlib import Path
from bench19 import start,runtime
from field19 import save,digest,fingerprint

RESTART=[
 ('大家，大家都来了，先进去坐吧。','大家都来了，先进去坐吧。'),
 ('我认为，我认为今天可以去趟公园。','我认为今天可以去趟公园。'),
 ('这次这次活动由班委来负责。','这次活动由班委来负责。'),
 ('你看，呃，老师都过来了。','你看，老师都过来了。'),
 ('这些都需要，呃，提前讨论一下。','这些都需要，提前讨论一下。'),
 ('在呃，昨天的比赛中，我们都拿到了好成绩。','在昨天的比赛中，我们都拿到了好成绩。'),
 ('对于这个呃地方，其实我也没有去过。','对于这个地方，其实我也没有去过。'),
 ('我们目前，我们目前还在研究这个问题。','我们目前还在研究这个问题。'),
 ('呃，今天主要是来布置会场的。','今天主要是来布置会场的。'),
 ('今天联欢会，呃，有很多节目，呃，有些是同学们自己排的。','今天联欢会，有很多节目，有些是同学们自己排的。'),
 ('所以说，呃，还是带上雨伞吧。','所以说，还是带上雨伞吧。'),
 ('我们有有一些新的想法。','我们有一些新的想法。')]
PROTECT='这是老师的原话 这是一位老师的留言 我背的是台词 这是我念的原稿 我照着课文说 这句话我故意这样说 要把这段话完整记下来 这只是另一位的意见 这是录音里的内容 错误要原样留下 你把每一个字都照搬 以上是我模仿的 不准删掉任何声音 请按原句写下 说错也一字不改 这是转述 这是别人说的 这是一段对话 开头那声也留下 别把口头禅去掉 这是甲乙双方说的 说得不好的地方也别动 故意停顿 刚才是在演示发音 完整记录给老师看 这是我在跟读 要复述一遍 不要帮我精简 我就是想要这种说法 所有的停顿要留下'.split()
RELATION='请 找 替 见 告诉 希望 把 还给 送给 要 等 爱 见过 欣赏 相信 帮 帮助 碰到 认识 看着 盯着 陪 面对 支持 鼓励 教 安慰 紧跟 轮到 拿给 拨给 服从 迎接 了解 怀念 惦记 欢迎 说服 选择 想起 邀请 关注 采访 反对 偏向 介绍给 递给 推荐 递交给'.split()


def negative():
    for x,_ in RESTART:
        for word in PROTECT:
            yield 'quote',word+'，'+x
            yield 'retention',x+word+'。'
    for a in ['我','我们','你们','他们','她们','大家']:
        for verb in RELATION:
            subject='我' if a!='我'else '他'
            for sep in ['','，','。']:
                yield 'roles',subject+verb+a+sep+a+'应该陪'+subject+'一起出门。'
    for intro in ('我觉得','这次','我认为','我们现在','这个问题','其实','我感觉','你们自己','咱们这'):
        for end in '一定要让大家知道 真的不能这么做 绝对不是这个意思 还得要再说一遍 才是最重要的 特别值得注意 还没决定 也不是不想去 还需要问问别人 不是那样 故意说两次给你听 他怎么能忘记 是不是没问题'.split():
            yield 'emphasis',intro+'，'+intro+end+'。'
    for word in '嗯了一声 呃了一下 打呃 打了一个呃 连着打了两声呃 呃逆 呃了声 嗯哼 嗯和啊 嗯这个字 嗯的意思 多了个呃 嗯也是答复 发了一个呃 打嗝似的呃 字幕有个呃'.split():
        for pre in ('他刚刚','我听见','大家知道','昨天上课时就','有人说他','你听清楚了他','大家在讨论'):
            yield 'sound',pre+word+'，然后就继续做别的事情了。'
    for first in '你能听见吗 你刚才说什么 真的收到了吗 要不要试试看 这下可以吧 今天请假了没有 几点出发 你现在要去哪儿 听得到没 你能不能陪我去'.split():
        for gap in ('？','。','，',''):
            for answer in ('嗯，我再想想。','嗯嗯，好啊。','呃，我明天再去。','呃，这种事不太好办。','嗯，我去一趟。'):
                yield 'response',first+gap+answer
    for unit in '一人 一点 一张 一行 一本 一楼 一批 一份 一天 一个 一个个 一笔 一段 一层 一处 一下子 一口 一班 一队 各个'.split():
        for sep in ('，','','、'):
            yield 'units','接着把它们'+unit+sep+unit+'地挨个拿出来。'


def run(a):
    import torch
    torch.cuda.set_per_process_memory_fraction(.145)
    editor,_=start(a.model)
    import fluent19 as flow
    groups={};issues=[];results=[]
    tests=list(negative())
    for name,s in tests:
        y,m=flow.readable(editor,s)
        groups.setdefault(name,Counter()).update(n=1,same=int(y==s))
        if y!=s:issues.append([name,s,y,m])
        results.append(y)
    opt=[];protected=0
    for x,answer in RESTART:
        value,meta=flow.readable(editor,x)
        if value!=x:
            opt.append([x,value,answer])
            for flag in ('manual','overlap','important','pairedReview','clockReview','gapReview'):
                assert flow.readable(editor,x,audit={flag:1})[0]==x
                protected+=1
            for term in (x,x[:-1]):
                assert flow.readable(editor,x,terms=(term,))[0]==x
                protected+=1
            assert flow.readable(editor,x,context='请逐字保留原话。')[0]==x
    extra=sum(v!=z for _,v,z in opt)
    print(len(tests),len(issues),len(opt),extra,protected,groups,flush=True)
    save(a.output,dict(tests=len(tests),cases=fingerprint(tests),script=digest(Path(__file__)),runtime=runtime(a.model),
                model=editor.config['checkpoint'],groups=groups,issues=issues,predictions=fingerprint(results),
                opted=opt,positive=len(RESTART),protected=protected))
    if a.require:assert not issues and len(opt)>=4 and not extra


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Assertions required')
    p=argparse.ArgumentParser()
    p.add_argument('model',type=Path)
    p.add_argument('output',type=Path)
    p.add_argument('--require',action='store_true')
    run(p.parse_args())
