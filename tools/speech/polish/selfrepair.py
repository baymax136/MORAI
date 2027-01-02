"""Synthetic contrast pairs for recovering the speaker's final intention.

All emitted targets are copy or delete operations except for replayed 0.3 tasks.
Group conflicts, deliberate repetitions and reported speech remain verbatim.
"""
from random import Random

from codec import DELETE
from focus import clean
from fluency import generate as replay

DOMAINS = [
    ("茶几 货架 外包装 牌子 招牌 玻璃门 地图 名片 桌布", "挑 选 选用 用 改成 调成 换成 配成 设计成 设为",
     "藏青色 珊瑚色 墨绿色 黄色 白色 粉红色 橙色 红色 蓝灰色 暖色调 浅色的 深色的 格子的 纯色的 木头的 纸质的"),
    ("回程的路上 放学之后 参观结束后 路上 到了那边 咱们一起 过会儿", "到 去 赶到 回到 走到 绕到",
     "汽车站 西湖边 汽车城 学校 菜市场 游乐场 游泳馆 花园 体育场 南广场 大剧院 医院 食堂 宿舍 家附近的店 老城区 北边的院子"),
    ("客厅的盆栽 单车 舞台道具 旧衣服 小说 课本 行李 饼干 雨衣", "放在 放到 摆在 带到 搬到 放进 移到 放回 拿到 送到 拿去 寄到",
     "卧室 车上 走廊 楼顶 外面 家里面 屋外 门口 库房 西边的柜子 办公室 发货点 楼梯口 窗边的架子上 角落里 前面 最左边 下面"),
    ("这部分工作 下次的采访 意见反馈 小组展示 路演 演讲内容 活动流程", "找 交给 问一下 请 让 通知 告诉 请教 联系 留给 麻烦",
     "小吕 负责人 赵队长 姐姐 服务员 经理 讲解员 大家 孙老师 老师傅 团队代表 两位老师 她本人 学校的教练 市场部的同事"),
    ("第二场 旅行 会面 体检 同学会 假期 演出 登记 开课 家庭聚餐 报名", "安排在 放在 定在 改在 选在 约在 推到 提前到 改到 确定在 挪到",
     "周一 周二 周三 周四 周五 周六 周日 星期一 星期二 星期三 星期四 星期五 星期六 星期日 后天 今天 下个月 这个月的月底 周末"),
    ("咱们下午 在餐厅 我们路上 早上 午饭 我下楼以后 下车后", "买 吃 准备 吃点 买点 要 订 带 拿 选 试试 选购",
     "面包 水果 鸡肉 薯片 饺子 烧烤 煎饼 蔬菜 烤鱼 酸奶 火锅 馅饼 糯米饭 馒头 巧克力 方便面 苹果 葡萄 桃子 三明治 我带的蛋糕"),
    ("菜单 横幅 新项目 字幕 侧边栏 这份样表 功能键 页面 界面 显示器", "换成 改为 改成 设置成 设置为 设成 选用 用 调成 采用 选择",
     "竖版 横版 小图标 白底 透明 中文 英语 繁体字 手动 默认值 传统模式 普通模式 左对齐 自动隐藏 小窗口 全屏显示 黑底白字 上次保存的样式"),
]
INTRO = "打扰一下， 我刚收到回复， 有个事要麻烦你， 说到这儿， 针对刚才的问题， 过会儿， 先记下来， 麻烦， 对了， 说个题外话， 嗯， 好的， 听我说， 还有个想法， 刚才想了想，".split()
DEV_INTRO = "补充一条， 有件事情， 我今天的想法是， 我再说一下， 稍微说一下， 改一下我的回答，".split()
TAIL = ["。","。","。","好了。","比较方便。","，其他的先放一放。","，今天就到这里。","就行，不需要着急。","吧，具体原因我回头说。","，然后一起出发。","，暂时别动别的。","，可以吗？","会好一点。"]
CUES = ["不对","不对","不对","不对","口误","我说错了","说错了","噢不","哦不","啊不","不对我是说","等等还是","等一下还是","呃不对"]
ASR_CUES = ["阿不","奥不","哦布","啊布","噢布","口雾","口勿","噢，不","啊，不","我说错啦","我说错了啊","我说错了是"]
BEFORE = ["我记得","下午还要","这会儿应该","请你","我们可以","安排好了就","能不能","你看","大家说","看样子","请大家","准备","看起来","咱们是不是","你们记得","走之前","我听说","他觉得","我想","如果可以的话"]
AFTER = ["把它带回办公室","问一下其他人的意见","等到周末再决定","把上回的报告补上","加快推进这件事情","把东西都收起来","找个合适的时间见面","重新整理后面的内容","做点简单的准备","仔细检查一下线路","留意最新的消息","到会议室来一趟","核对列表里的内容","把海报贴到楼下","等他答复了再说","记得带水和背包","去食堂看一眼","跟同事好好商量一下","提早几分钟出发","把几份表格填好","处理好了再回来","读一遍我刚提交的资料","把车钥匙拿过来","把果汁放到冰箱里","尽快决定时间"]
ENDS = ["。","吧。","吗？","，可以吗？","，我再想想。","，记得告诉我。","，先不要太着急。"]
UNITS = "张 双 套 把 包 箱 盏 盒 杯 只 个 根 份 桶 支 条 本 件 块 瓶 台 片 组 盘 碗 盆".split()


def drop(s):
    return [[w,m,DELETE,""] for w,m,*_ in clean(s)]


def corrective(rng):
    pick=rng.choice
    subject,verbs,values=pick(DOMAINS)
    s,v=pick(subject.split()),pick(verbs.split())
    a,b=rng.sample(values.split(),2)
    if rng.random()<.14:
        s=pick(["一共","大家","咱们先","临时","现在","这批先","今晚"])
        v=pick("订 拿 买 加 准备 要 点 留 再要 搬 选 预订".split())
        unit=pick(UNITS)
        a,b=[x+unit for x in rng.sample("两 三 四 五 九 十 七 八 六 十五 4 6 18 20 33".split(),2)]
    verb=pick(["","","","","先","统一","暂时","再","还是"])+v
    join=lambda: pick(["，","，","","。","，","","，"])
    if rng.random()<.32:
        frame=pick([
          s+verb+a+"，"+verb+b+"会怎么样？",
          "我说"+verb+a+"不对，"+verb+b+"也不太好。",
          "他说"+s+verb+a+"，不对，"+verb+b+"，但是还没定。",
          "如果"+verb+a+"不对，"+verb+b+"行得通吗？",
          s+verb+a+"不对，"+verb+b+"也不对。",
          s+verb+a+"，朋友"+verb+b+"。",
          "并不是"+verb+a+"，我是说不知道"+verb+b+"是否合适。",
          s+verb+a+"，另外还想"+verb+b+"。",
          "你问我"+verb+a+"对不对，"+verb+b+"要等下次再说。",
          "到底"+verb+a+"还是"+verb+b+"？",
          s+verb+a+"不对，"+verb+b+"也太麻烦，先别动。",
          "要是"+verb+a+"不对的话就"+verb+b+"。",
          "先别"+verb+a+"，"+verb+b+"也得问一下。",
          "我"+verb+a+"，阿布"+verb+b+"。"
        ])
        return clean(frame)
    cue=pick(ASR_CUES if rng.random()<.16 else CUES)
    restart=pick([verb,verb,verb,verb,verb,v,"",""])
    prefix=s+verb
    if rng.random()<.12:
        restart=prefix
    return clean(prefix)+drop(a+join()+cue+join()+restart)+clean(b+pick(TAIL))


def restarts(rng):
    pick=rng.choice
    head,tail=pick(BEFORE),pick(AFTER)
    index=rng.randint(0,min(5,len(tail)-2))
    intro=head+tail[:index]
    bridge=pick(["，","","","。","，","：","，嗯，","，呃，"])
    if rng.random()<.29:
        line=pick([intro+"，"+intro+"！","请重复一遍，"+intro+"，"+intro+"。",
            "需要"+tail+"，"+tail+"之前先说一声。","你问我"+tail+"，"+tail+"以后该怎么办？",
            "记得"+tail+"，"+tail+"的原因你明白吗？",
            "他"+head+"，"+head+"的意思是先问我。","这个问题很重要，很重要。",
            "别着急，别着急，"+tail+"。","我还没决定，决定好再通知你。",
            "能不能"+tail+"，"+tail+"的话先给我电话。"])
        return clean(line)
    if rng.random()<.3 and index>=2:
        return clean(head)+drop(tail[:index]+bridge)+clean(tail+pick(ENDS))
    return drop(intro+bridge)+clean(head+tail+pick(ENDS))


def generate(path,seed,count,dev=False):
    rng=Random(seed)
    for _ in range(count):
        parts=[]
        for _ in range(rng.choice([1,1,1,1,2,2,3])):
            if rng.random()<.55:
                parts+=clean(rng.choice(DEV_INTRO if dev else INTRO))
            parts+=(corrective(rng) if rng.random()<.60 else restarts(rng))
        if len(parts)>144:
            continue
        rate=rng.choice([0,0,0,.1,.25,.6,1])
        for t in parts:
            if rng.random()<rate:
                t[1]=""
            elif rng.random()<.027:
                t[1]=rng.choice(["，","。","，","？"])
        yield parts
    yield from replay(path,seed+134,count//2,dev)
