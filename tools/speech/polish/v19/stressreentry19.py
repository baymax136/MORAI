"""Exact reentry counterexamples. No recorded speech needed."""
import argparse
from collections import Counter
from pathlib import Path
from bench19 import start,runtime
from field19 import digest,fingerprint,save

POSITIVE=[
 ('同学们可以先先商量一下路线。','同学们可以先商量一下路线。'),
 ('老师觉得自自己也应该参加。','老师觉得自己也应该参加。'),
 ('大家明天再再去拿一下吧。','大家明天再去拿一下吧。'),
 ('所以说咱咱们各自想一想。','所以说咱们各自想一想。'),
 ('他目前正在正在筹备活动。','他目前正在筹备活动。'),
 ('然后我们收集了收集了大量资料。','然后我们收集了大量资料。'),
 ('每个每个队伍都可以参加。','每个队伍都可以参加。'),
 ('同学们已经已经到教室了。','同学们已经到教室了。'),
 ('我们这些朋友都在这个学校上学，呃。','我们这些朋友都在这个学校上学。'),
 ('以后咱们还是以以当地情况为主。','以后咱们还是以当地情况为主。'),
 ('我觉得这这样安排就挺好的。','我觉得这样安排就挺好的。'),
 ('就是，呃，按小组分配到每每个小朋友。','就是，按小组分配到每个小朋友。'),
 ('现在这边可能需要提提高一点效率。','现在这边可能需要提高一点效率。'),
 ('之前大家也把这件事情做了做了详细说明。','之前大家也把这件事情做了详细说明。'),
]

def controls():
    seen=set()
    for k,t in rows():
        if t not in seen:
            seen.add(t)
            yield k,t


def rows():
    for word in '先 再 也 都 以 何 巧 双 真 安 咱 早 建 发 成 关 帮 学 自 创 加 进 常 为 先 乐 研 现 邦 欢 进 慧 开 田 静 佳 宁 明 小 初 夏'.split():
        repeat=word*2
        for t in ('{0}同学今天做了个好榜样。','给{0}准备好书包吧。','明天我去找{0}一起出门。','一定要记得提醒{0}早点回家。','下次换{0}考虑一下这个问题。','大家都很喜欢{0}送的生日礼物。','欢迎{0}加入我们这个大家庭。','本周由{0}去取资料。','小朋友名叫{0}，是他家里的老大。','刚刚通知{0}收下了那些资料。','昨天让{0}去学校开会了。','我带着{0}出来一起玩会儿。'):
            yield 'name',t.format(repeat)
    for word in '每个 每次 每月 每周 每天 每人 每位 每年 每本 每件 每项 每组 每一份 每一个 单位 教室 部门 班级 地区 人员 需求 方案 项目 决定 意见 其他 一点 一次 一件 一句 一排 一车 一个 一条 一人 一页 一年 这种 这样的 好的'.split():
        for s in ('','，'):
            for p in ('按{0}地来，不要着急。','大家{0}慢慢地分。','他们{0}逐个核对一遍。','之前是{0}分开来做的。','就让大家把它{0}排列好。'):
                yield 'distribution',p.format(word+s+word)
    for word in '只是 本来 完全 确实 已经 正在 当然 恰恰 主要 每次 这个 这次 目前 其实 可能 还是 需要 同时 原来的 准备好 通过了 通过 现在 发现了 认识了 今年 这边 下面 这一点 当时 到时候 因为 所以 我觉得 我认为 我们 还有 然后 可能是'.split():
        for sep in ('，','，呃，',''):
            for rest in ('才是最合适的。','真的有必要吗？','必须跟上次保持一致。','千万要记好。','就是我想表达的意思。','不用猜第二遍。','绝对是正确的。','肯定能做到。','不许再来一次。','特别特别重要。'):
                yield 'focus','我觉得'+word+sep+word+rest
    for word in '研究 讨论 分析 整理 收集 处理 解决 宣传 了解 总结 搬动 走访 完善 保护 加强 关照 关心 练习 说说 体谅 交流 体验 尝试 帮助 辅导 认识 学习 选择 参与 合作 布置 协调 准备 谈论 关注 注意 体会 贡献 消化 考虑 感受 比较 工作 测试 确认 合计 改善 休息'.split():
        for expr in ('下周先{0}这些新项目。','大家可以{0}这个问题。','还应该{0}以前的方案。','有空也来{0}新方法吧。'):
            yield 'aspect',expr.format(word*2)
    for head in '他说一声 他们答复的是 你发个音给我听 她回复的是 还原声音 给我举例子 小朋友在打嗝 老师问他一声 你听听最后一个字 你告诉我那个词怎么念 他说的第一个字就是 我想把语气全部保存下来 我的答案是 我刚才那个字是 我们来听他的发音 你听我最后怎么回答 问得他结结巴巴的 就听着他嘴里一直在念 这个人学小孩说话 下面讲的是拟声词 他最后又加了两个音'.split():
        for sep in ('，','。',''):
            for x in ('呃。','呃，呃。','嗯。','呃呃。'):
                yield 'response','今天在这里，'+head+sep+x
    for t in ('我们先以以色列为例说明。','他的目的都是为了以后以后代为重。','学校目前先先后后选了好几个人。','他就就业问题提出意见。',
              '刚刚关于支持持续发展进行了讨论。','你们应该用实际行动行动起来。','最重要的是每每说到这里她就笑了。','他还在在校生群里。',
              '他们也有有趣的地方。','我们原来还是以以前的工作经验为主。','在草地上开展展示活动。','社区联合合作社一起做的。',
              '这次要给给过我们帮助的人发奖。','现在还在在场人员面前讲话。','你要先去问问看。','他也想帮帮自己的朋友。',
              '大家是是非非都分不清了。','他在想想想和做做做有什么不同。','我们不是说有有钱人就行。','他就就读学校作了介绍。',
              '谁说你一定不行。呃，我还没有考虑好。','不是要看大家的意见吗。呃，就那样吧。','你还有问题没有，呃。','人人都愿意参与。',
              '主要是他俩同名同姓，一位先先出门。','你们要细细地考虑这个问题。','他说真真正在考虑。','我认为今天强调强调这个问题是好的。'):
        yield 'split',t


def run(a):
    import torch
    torch.cuda.set_per_process_memory_fraction(.14)
    e,_=start(a.root)
    from fluent19 import readable
    items=list(controls())
    values=[]
    counts={};issues=[]
    for label,t in items:
        y,m=readable(e,t)
        values.append(y)
        counts.setdefault(label,Counter()).update(n=1,identical=int(y==t))
        if y!=t:issues.append([label,t,y,m])
    admitted=[]
    for x,z in POSITIVE:
        y,m=readable(e,x)
        if y!=x:
            admitted.append([x,y,z])
            assert readable(e,x,terms=(x[:-1],))[0]==x
            assert readable(e,x,audit={'overlap':1})[0]==x
    def retained(s,t):
        it=iter(t)
        return all(c in it for c in s)
    # With two annotated repairs, a verified subset is an improvement.
    wrong=sum(not (retained(z,y) and retained(y,x)) for x,y,z in admitted)
    exact=sum(y==z for x,y,z in admitted)
    print(len(values),len(issues),len(admitted),exact,wrong,counts,flush=True)
    save(a.output,dict(source=digest(Path(__file__)),runtime=runtime(a.root),checkpoint=e.config['checkpoint'],
                       tests=fingerprint(items),outputs=fingerprint(values),groups=counts,issues=issues,
                       positive=len(POSITIVE),accepted=admitted,exact=exact,wrong=wrong))
    if a.require:assert not issues and wrong==0


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Assertions required')
    parser=argparse.ArgumentParser()
    parser.add_argument('root',type=Path)
    parser.add_argument('output',type=Path)
    parser.add_argument('--require',action='store_true')
    run(parser.parse_args())

