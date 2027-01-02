"""Minimal pairs and controls for interrupted words in readable mode."""
from pathlib import Path
import argparse
from collections import Counter
from field19 import fingerprint,digest,save
from bench19 import start,runtime

PAIRS=[
    ('我们希望提高提高后续的效率。',None),
    ('我觉得应应该再等等消息。','我觉得应该再等等消息。'),
    ('他们将这些资料整理成，整理成分类手册。','他们将这些资料整理成分类手册。'),
    ('我觉得这这种情况很少见。','我觉得这种情况很少见。'),
    ('这里需要提提高工作效率。','这里需要提高工作效率。'),
    ('咱们先先看一下大家的意见。','咱们先看一下大家的意见。'),
    ('我们想让小朋友更加的，呃，更加的耐心一点。','我们想让小朋友更加的耐心一点。'),
    ('大家都发现了发现了很多新的问题。','大家都发现了很多新的问题。'),
    ('这次活动主要是以以交流为目的。','这次活动主要是以交流为目的。'),
    ('每位每位同事到这里领张表。','每位同事到这里领张表。'),
    ('这个工作工作之后的安排也得想想。','这个工作之后的安排也得想想。'),
    ('他们申请了申请了一个场地。','他们申请了一个场地。'),
    ('希望大家先先整理一下思路。','希望大家先整理一下思路。'),
    ('现在需要确确认一下参加人数。','现在需要确认一下参加人数。'),
    ('同学们会觉得，这这方面也有价值。','同学们会觉得，这方面也有价值。'),
    ('咱们考虑的是，考虑的是如何处理这个问题。','咱们考虑的是如何处理这个问题。'),
    ('这次考试考试之后的休息时间太短了。','这次考试之后的休息时间太短了。'),
    ('今天的活动以以体验为主。','今天的活动以体验为主。'),
    ('在这里我们都都喜欢这个节目。','在这里我们都喜欢这个节目。'),
    ('上回有的同事提出来要换成换成另一种颜色。','上回有的同事提出来要换成另一种颜色。')
]


def negatives():
    for char in ('展','先','再','也','就','进','学','若','国','提','自','为','以','开','双','达','乐','多','佳','田','来','小','安','你','晨','宁','然','丽','欣','微','静','创','飞','金','红','高','好','真','萌','星','帮'):
        for template in ('她的{}同学马上就要来了。','这次老师选{}去参加比赛。','现在请{}给大家唱首歌。','等一下要跟{}一起回去。','待会儿由{}发东西给你们。','还记得通知{}准备演讲。','他们一起去找{}确认一下吧。','下个月轮到{}负责活动。','负责人让{}先安排一下吧。','我们欢迎{}加入这个班级。'):
            yield 'name',template.format(char*2)
    for a,b in [('以','色列的时间为准'),('以','往的标准为准'),('以','后来的结果为准'),('以','前的价格为准'),('以','下发的时间为准'),('以','前的节目为例'),('以','后的人为主'),('就','业问题提了建议'),('再','见这个题目讲两句'),('在','校生中名列前茅'),('和','平医院签了约'),('对','方的话有疑问'),('有','趣的东西带来'),('有','关情况的资料'),('先','后后来了很多次'),('各个','慢慢分配比较好')]:
        for p in ('','我们','大家','咱们','同学们','这个地方','当时，','现在','我们还是','从今天开始'):
            yield 'boundary',p+a*2+b+'。'
    for word in '转成 整理成 来自于 发生在 改为 这些 我 负责 可以 懂得 学习 生产 来往 开会 比赛 上课 运动 下班 周末 上午 每天 每组 每位 主要是 大部分的 更加的 尤其是 关于这个 需要把'.split():
        for p in ('，','，呃，',''):
            for right in ('才是我想说的。','到底怎么理解才对。','真的要说两遍！','那个发音我听不清楚。','表示很着急。','难道只能这么讲吗？','就是我喜欢的句子。','这句话很有意思。','也有不同的解释。','的确是两个人的原话。','第一次说得太小声。','前面两个字不要动。'):
                yield 'quote','我觉得'+word+p+word+right
    for word in '整理 确认 协调 回忆 陪伴 关照 处理 练习 交流 复习 解决 体验 参与 研究 熟悉 检查 注意 工作 学习 讨论 准备 运动 走动 拜访 讨论 锻炼 询问 训练 会 会计 想 看 试 挑 说 按 算'.split():
        for expr in ('大家再{}这个方案。','您先{}再告诉我。','我们{}具体的做法吧。','下班再{}吧。','可以随便{}他们。'):
            yield 'lexical',expr.format(word+word)
    for word in '每个 每天 每月 每年 每周 各个 每位 每次 每组 一组 一批 一次 一件 一份'.split():
        for expr in ('他们{}逐个发下来。','要按{}分开来处理。','大家{}都一样重要。','这里{}慢慢地对照一下。','之前是{}挨个确认的。','这是{}依次轮流的。'):
            yield 'count',expr.format(word*2)
    for x,y in PAIRS:
        if y is None:yield 'aspect',x
        else:
            for a,b in (('说的是“','”'),('请照原话记录，',''),('他在学我说话，',''),('老师讲了，',''),('对方说，',''),('','前面的停顿也要记下来。'),('','他是故意这么说的。'),('','刚才这句话还是留着。'),('','重点是强调这些词。'),('这是他模仿的声音，',''),('她问我，','')):
                yield 'retain',a+x+b


def run(a):
    import torch
    torch.cuda.set_per_process_memory_fraction(.14)
    e,_=start(a.root)
    from fluent19 import readable
    source=list(dict.fromkeys(negatives()))
    counts={}
    errors=[];kept=[]
    for kind,x in source:
        y,m=readable(e,x)
        counts.setdefault(kind,Counter()).update(n=1,same=int(x==y))
        kept.append(y)
        if x!=y:errors.append([kind,x,y,m])
    changed=[];bad=0;tested=0
    for x,z in PAIRS:
        if z is None:continue
        y,m=readable(e,x)
        tested+=1
        if y!=x:
            changed.append([x,y,z])
            bad+=int(y!=z)
            for k in ('manual','overlap','clockReview','gapReview','timeReview'):
                assert readable(e,x,audit={k:1})[0]==x
            assert readable(e,x,terms=(x,))[0]==x
            assert readable(e,x,context='前面和后面都逐字保留。')[0]==x
    save(a.output,dict(source=digest(Path(__file__)),runtime=runtime(a.root),checkpoint=e.config['checkpoint'],
        tests=fingerprint(source),outputs=fingerprint(kept),groups=counts,issues=errors,positive=tested,
        accepted=changed,wrong=bad))
    print('words',len(source),len(errors),len(changed),bad,counts,flush=True)
    if a.require:assert not errors and not bad


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Assertions required')
    p=argparse.ArgumentParser()
    p.add_argument('root',type=Path)
    p.add_argument('output',type=Path)
    p.add_argument('--require',action='store_true')
    run(p.parse_args())
