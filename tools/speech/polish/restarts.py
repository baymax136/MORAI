"""False starts, interrupted phrases, intentional repetition and ordinary reads."""
from random import Random
import re
from focus import clean
from selfrepair import drop, generate as replay

PRONOUN="我们 你们 这边 我们这边 大家 老师 他们 孩子们 家里人 朋友们".split()
LINK="然后 接着 所以 其实 这样 不过 总之 比如 或者 反正 反而 还有 希望 觉得 可以 应该 可能 今天 明天 现在 目前 当时 开始 计划 打算 还是 想要 问问 准备 再次 试着 考虑".split()
OPEN="请先问问 我想确认一个问题 正常情况下 自从搬进来以后 我准备出门 去年暑假 临走的时候 我跟你说 车站离这里 过一会儿 路上遇到 过段时间 坐车以前 我还没有 说到这里 有没有可能 我一直在想 我想请问一下 先看一下 你看看 这里有没有 我们先讨论一下 我们发现 最近听说 要是可以的话 下周放假之前 明早起床以后 说实在的 我一直觉得 能不能帮忙 说回刚刚的安排 想知道 只要有机会 周五之前 上次你们过来时 等了这么久 一开始我觉得 如果你同意 还有一个办法 我打算先看看 有件事需要说明 我后来才知道".split()
OTHER="假期过完 下周一以前 我忘了问 还有个小疑问 也许你会觉得 应该有时间 我跟大家讲一讲 说到上个月 我比较好奇 下雨之前 晚些时候 到家之后".split()
LEAD=["","","","刚刚看到了消息，","关于上次的问题，","不赶时间的话，","平常","你看，","上次我也遇到了，","麻烦你，","嗯，","之前","可惜","回去以后","这里","不然","那会儿","这么说吧，","下一步"]
FOLLOW="等消息 再商量一下 重新列个清单 先把东西拿出来 想办法回家 一起去听课 准备好所有材料 赶紧去取快递 看天气再决定 有时间就过来 进门以后坐一会儿 还有很多事情没处理完 可能需要另找地方停车 想让孩子早点回家 距离下一站还有多远 希望这回能顺利一点 准备下班后去买点水果 需要多留一把钥匙 今天没办法去机场 没有收到任何通知 衣服记得晾起来 能找到以前的照片吗 怎样才能按时到达 这件事是不是还有别的办法 我给你带了些吃的 这边的路已经修好了吗 希望能把前面的事情说清楚 安排个空闲的时间 还能找到去年的材料 核实具体情况 希望他能打个电话过来".split()
JOIN=["","","","","，","，","，","。","。","，呃，","，嗯，","嗯","，那个，","，那个","，就是，","，啊，"]
SHOUT="快走 注意 没事 小心 停 等一等 快点 先别动 不可以 立刻停下 必须 不能 真的 对对对 加油 一定 记住 慢一点 好的 没关系 睡吧 谢谢 不是 这很重要 赶快回来 快跑 看这里".split()
NOUN="空气 太阳 水平 过程 位置 性格 压力 会议 心情 原则 熟人 小伙子 队长 河边 书房 消息 小区 交通 结果 第一步 结论 鸟类 植物 生产 意义 时间 任务 预算 条件 地图 作业 背景 视频 录音".split()
DOUBLE="慢慢 刚刚 试试 红红 说说 走走 画画 练练 谈谈 看看 想想 爷爷 叔叔 姐姐 妈妈 明明 星星 仅仅 常常 偏偏 纷纷 整整 亲亲 过过 人人 年年 处处 家家 天天 早早 往往 放放 好好 代代 村村 声声 点点 个个 高高兴兴 明明白白".split()


def clauses(path):
    rows=sorted({line.split("\t")[2] for line in path.read_text("utf8").splitlines()})
    return sorted({s for x in rows for s in re.split("[、，。：；？！]",x)
                   if 7<=len(s)<=30 and re.fullmatch("[一-鿿]+",s)})


def intentional(r):
    p=r.choice
    noun=p(NOUN)
    shout=p(SHOUT)
    word=p(OPEN+PRONOUN+LINK)
    part=p(FOLLOW)
    times=p(["两次","两遍","三遍","几遍"])
    return clean(p(LEAD)+p([
        shout+"，"+shout+p(["！","！","。","，"+part+"。"]),
        p(["口号是","大声念","他说了"+times+"，","请重复"+times+"，","强调一下，","原文是"])+word+p(["","，"])+word+"。",
        p(["在说","朋友说","这就是","你刚才说的是","昨天提到的","要保护的是","最值得注意的是","这是我看到的"])+noun+"，"+noun+p(["很重要。","一直没有变化。","是有原因的。","可能和你想的不一样。","以后会再谈。"]),
        "你问我要不要"+noun+"，"+noun+"的事情以后再说。",
        "我说"+word+"，"+word+p(["的意思是","有问题吗？","以后就应该","之前需要"])+part+"。",
        "他先说"+word+"，又说"+word+"，大家都听见了。",
        p(["他们","这里的孩子","我想","我说","我们去","他喜欢"])+p(DOUBLE)+part+"。",
        "他让我们"+part+"，"+part+"的原因你都知道。",
        p(["记得","他说","我告诉你","提醒大家","出口处","广播里说"])+shout+"，"+shout+"！",
        "到时候"+noun+"会变化，"+noun+"也可能保持原样。",
        "他们都说"+shout+"，"+shout+"。"
    ]))


def restart(r,source,dev):
    p=r.choice
    tail=p(FOLLOW)
    head=p(OTHER if dev else OPEN)
    kind=r.randrange(12)
    if kind<3:
        head=p(PRONOUN+LINK)
    elif kind<6:
        line=p(source)
        end=r.randint(2,min(len(line)-3,12))
        head,tail=line[:end],line[end:]+p(["","，"+tail])
    elif kind==6:
        head=p(["我","这","再","还","就","在","先","他","想","把","让","有","要","说","对","去","给","是","能","没"])
        tail=p(["去拿东西","弄明白这件事","看看周边环境","这样说比较合适","赶紧回去","用之前的办法","重新检查一次"])
    elif kind==7:
        head+=tail[:r.randint(0,3)]
    elif kind==8:
        head=p(["几天后","过两周","还有两天","请你帮我看一下","先想一想","请帮我核对一下","第一步是","现在有个问题","我还想问一下","晚一点","这个时候我觉得"])
    prefix=clean(p(LEAD))
    abandoned=head+p(JOIN)
    if r.random()<.13 and len(head)>=3:
        abandoned=head+p(["的","啊","了"])+"，"
    if r.random()<.14:
        abandoned=head+p(["，","","。"])+abandoned
    return prefix+drop(abandoned)+clean(head+tail+p(["。","，你觉得呢？","吧。","，记得说一声。","。","。"]))


def generate(path,seed,count,dev=False):
    r=Random(seed)
    source=clauses(path)
    for _ in range(count):
        row=[]
        for _ in range(r.choice([1,1,1,1,2])):
            n=r.random()
            if n<.24:
                row+=intentional(r)
            elif n<.42:
                row+=clean(r.choice(LEAD)+r.choice(source)+r.choice(["。","，"+r.choice(FOLLOW)+"。"]))
            else:
                row+=restart(r,source,dev)
        if not 3<=len(row)<=144:
            continue
        rate=r.choice([0,0,0,.25,.65,1])
        for t in row:
            if r.random()<rate:
                t[1]=""
        yield row
    yield from replay(path,seed+51,count//2,dev)
