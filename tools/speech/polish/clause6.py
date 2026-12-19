"""Restart continuations, repairs, local homophones and their hard negatives.

No test examples or external polisher predictions are used. Each training
position is copy, drop, or an aligned substitution into the existing alphabet.
"""
import hashlib
import re
from random import Random
from codec import BLANK, DELETE, split
from focus import clean, edits
from selfrepair import drop
from restarts import clauses, generate as replay, intentional, OPEN, PRONOUN, LINK, FOLLOW, NOUN, LEAD
from train import distinct_rows
from interrupt6 import load

SEED=805331
INTRO="""我刚刚在 我周末打算 我打算今天 我想去问 我们还是先 既然你们也 有个地方我还不 太晚了要不 要不然明早 我现在还没 还有件事要 我刚才给他 我看他已经 记得有人提过 这次他讲的 之后我还想 请问这个地方 麻烦帮我 你有没有见过 请你先把 你能不能 他们还在 这几个东西都 发现好像有点 新款的 回家路上 咱们直接 目前看来 接下来要做的 就目前的情况 我昨天下午 最好还是 说起来这个 等我忙完 能麻烦你帮忙 这个事情我看 你看能不能 如果真要 我觉得可以 他好像还没 后来我们就 既然大家都 假如没有 之前你不是 可能是因为 还有一件事情 这次主要想 周末我们去 那个时候的 我有件事想 提前一点 让我先把 这家店是不是 我真的很希望 我并没有 到了之后 有机会的话 我想跟你说件 对这个项目 我现在打算 你要是有空 等到你们都 下次有空再 把刚刚收到的 最后要记得 谁记得 我发现这里 应该还有人 旁边这个人 我原来以为 他当时说他 我想起来了 原计划是 可以麻烦您""".split()
OTHER="""前两天我们 你到的时候 抽空的话 既然已经决定 现在如果能 目前还有个 我看你最近 先替大家 我忘记问你 她还在等 好像还能 现在能否""".split()
HES=["，","。","，","，","","","，嗯，","嗯","。嗯，","，呃，","呃","，那个，","，就是，","，啊，","。那个，","，额，","。哎，","，怎么说呢，","，嗯那个，","，呃就是，"]
ENDINGS="""帮忙写完记录 带回去给你 记得去看医生 重新整理一下资料 先看看大家的意见 进去问一下价格 给我买个东西 把门口的自行车挪走 帮我找到那份材料 联系报社的人 借一辆车来练习 另外订个包厢 找家书店逛逛 拿到入场券 把东西收拾一下 一起去跑步 讲个有趣的故事 介绍附近的学校 准备一把雨伞 计划明年的旅行 想清楚之后再说 处理上次的问题 重新做一次检查 讨论这笔开支 租辆车去海边 替你看过照片了 带着行李出发 按原计划进行 想个办法解决问题 先把行李收好 等到下个月 装上新的零件 帮他做完作业 问路边的工作人员 看起来有点奇怪 可能需要再等一会儿 等不到了 找不到了 有个新想法 觉得有点不太对劲""".split()
ATTR=[("买","外套 围巾 皮鞋 牛奶 手表 鸡肉"),("去","上海 桂林 郑州 青岛 西安"),
      ("换成","白色 咖色 粉色 灰色 红色 黑色 褐色"),("改成","横排 竖排 横向 竖向 透明 纯色"),
      ("定在","会议室 前厅 礼堂 餐厅 篮球场"),
      ("用","方盒 纸袋 塑料袋 玻璃杯 陶瓷杯"),("找","经理 老师 司机 主管 店员 那个同事"),
      ("带","门票 单据 相机 照片 证件"),("拿","笔记本 计算器 耳机 水杯 铅笔"),
      ("吃","火锅 羊肉串 馄饨 包子 水饺 炒饭"),("坐","公交车 火车 飞机 出租车 轮船"),
      ("寄给","小张 小吴 小胡 小马 小田 老陈"),("安排在","早上 下午 傍晚 凌晨 中午 周末")]
# Good, homophone, supporting evidence (can follow the word), local frames, literal frames.
CONTRAST=[
 ("服务器","服务区","主机掉线 后台维护 网管正在扩容 数据中心要停机 硬盘坏了",
  "这台@怎么又卡住了 新加的@可以用了 换个@就能继续 那几台@性能太差 这边的@需要重启 @的内存不够",
  "在下个@休息 @里的小卖部 经过前方@ @的洗手间在哪 高速公路上有@"),
 ("连接","链接","无线信号很差 设备配对之后 断开后才发现 宽带不稳定 耳机连不上",
  "网络@失败 无线@断开 蓝牙@还不稳定 需要建立@ 两台设备之间的@ 刚才的@已经中断",
  "网页@失效 分享一下@ 点击@就能看 邀请@发给我 这个@打不开 复制购买@ 打开下载@"),
 ("日志","日记","系统出了故障 应用又崩溃了 查查后台网络 进程异常 业务调用失败",
  "调出系统@ 整理运行@ 导出错误@ 检查访问@ 清理服务端的@ 查看异常@ 崩溃@在哪",
  "生活@ 翻开他的@ 写篇@ 读小学的@ 记一本@ 我今天写了@"),
 ("超时","超市","网络断断续续 访问失败 请求一直不成功 无法使用这个客户端",
  "等待@ 读取@ 请求@了 连接@ 已经提示@ 操作@ 访问@ 页面加载@",
  "去@逛逛 @还没开门 旁边有家@ @里买的 进了附近的@ 上班路上的@"),
 ("登录","登陆","账号被锁定了 系统要求验证 忘了密码 身份校验失败",
  "无法@ @账号 重新@ @时需要验证码 用户@ 当前@失败 不能@平台",
  "台风即将@ 战士们开始@ 明早在岛上@ 岸边是@的地点"),
 ("重试","重视","请求超时 服务暂时不可用 重新发起请求 没有收到回应 下载失败",
  "系统会自动@ 自动@几次 延迟@ 过会再@ 剩余@次数 失败后@ 间隔一秒再@ @的间隔",
  "请大家@这件事 应该@他的意见 对此十分@ 值得@ 我们一直很@ 特别@工作质量"),
 ("权限","全线","账号受限制 需要系统授权 管理员才能打开 不能写入文件",
  "读取@ 申请访问@ 需要管理员@ 当前没有@ 缺少操作@ 写入@不足 检查用户@",
  "地铁@开通 通车后@提速 交通已经@恢复 线路@关闭 @施工"),
 ("响应","相应","用户等待很久了 请求已经发出 服务延迟很大 应用卡死",
  "提升@速度 @时间比较短 系统一直没有@ 加快@ 缩短@时长 界面未@",
  "给出@说明 找到@的资料 采取@措施 提供@支持 需要@文件 根据情况做@调整"),
 ("语音","语言","需要打开麦克风 用手机听写 说话时请靠近话筒 录音效果差",
  "切换到@输入 打开@输入法 @识别功能 @转文字 @消息 在@通话中",
  "这门@ 学习外语和编程@ 修改系统@ @表达 @设置 选择适用的@"),
 ("接口","借口","后端已经更新 需要鉴权 服务端出错 文档里有参数",
  "调用@ 新增@ @返回失败 测试这个@ 对接外部@ 获取@地址",
  "他在找@ 迟到的@ 嘴里都是@ 这只是个@ 不要再编@"),
 ("配置","配制","设置还没有保存 服务启动失败 这是环境变量 在启动程序前",
  "加载@文件 更新@参数 @没有生效 缺少@ 检查网络@",
  "@药水 正在@试剂 按比例@ @浓度较低的溶液"),
 ("调试","调式","需要用开发环境 代码有问题 断点没有生效",
  "进行程序@ 远程@ 开启@模式 @这个程序",
  "这首歌的@ 用什么@弹奏 乐曲的@"),
 ("缓存","缓冲","磁盘空间不足 网站刚刚更新 网页有问题",
  "清空@ 浏览器@ 清理图片@ 读取本地@",
  "容器的@区 中间的@地带 留出@时间 视频正在@")
]
# Each prefix leads to both positive and negative cases. No phrase below
# is a runtime mapping. Only same-length edits are supervised.
MISC=[
 ("缓存","缓寸"),("重试","重事"),("记录","记路"),("系统","系桶"),("语音","羽音"),
 ("文件","文见"),("环境","环镜"),("文档","文挡"),("检查","剪查"),("设置","设制"),
 ("软件","软见"),("网络","网洛"),("按键","按建"),("连接","连街"),("程序","成序"),
 ("数据","数居"),("代码","代吗"),("分析","分晰"),("版本","板本"),("配置","佩置"),
 ("质量","制量"),("报告","报高"),("办法","办发"),("下载","下栽"),("模块","模快"),
 ("天气","天汽"),("显示","显式"),("气温","汽温"),("温度","温渡"),("湿度","失度"),
 ("交通","交痛"),("资料","资聊"),("输入","输人"),("结果","结裹"),("任务","任物"),
 ("信息","信西"),("运行","运型"),("计划","计化"),("字幕","字慕"),("相机","像机"),
 ("历史","历使"),("保存","保村"),("工作","工做"),("经验","经艳"),("操作","操做"),
 ("设备","设被"),("时间","时建"),("视频","视屏"),("听写","听血"),("电话","电化"),
 ("空间","空见"),("情况","请况"),("问题","问提"),("稳定","稳订"),("政策","正策"),
 ("提醒","提省"),("处理","处里"),("技术","技数"),("消息","消习"),("调整","调正"),
 ("空间","空问"),("窗户","窗护"),("确认","确任"),("测试","测视"),("机器","机气"),
 ("效果","效国"),("自动","自冻"),("安排","安拍"),("整理","整里"),("解释","解是"),
 ("语言","语研"),("识别","识遍"),("研究","研就"),("自然","自燃"),("国际","国记"),
 ("价格","价隔"),("相同","想同"),("建议","建义"),("重复","从复"),("完成","完程")
]
ADVERBS="一下 一个 一点 一下子 一会儿 一件 一阵 有个 再次 这回 那个 这个".split()


def configure(spec):
    confusions={}
    for good,bad,*_ in CONTRAST+MISC:
        confusions.setdefault(good,[]).append(bad)
    novel=sorted({a for term,errors in confusions.items() for bad in errors
                  for a,b in zip(term,bad) if a!=b}-set(spec["actions"]))
    spec["actions"]+=novel
    spec["contextTerms"]=confusions
    return len(novel)


def term(r,dev,source):
    p=r.choice
    phrase=p(LEAD)+p(["","今天","这两天","刚刚","上次听说","最近","目前","看样子","我记得","还有，"])
    q=r.random()
    if q<.51:
        good,bad,hints,correct,literal=p(CONTRAST)
        stem=p(hints.split())
        local=p((correct if r.random()<.60 else literal).split())
        use=good if local in correct.split() else bad
        orig=bad if use==bad or r.random()<.84 else good
        if r.random()<.20:
            stem=p(p(CONTRAST)[2].split())
        context=stem+p(["。","。","，","。然后","，所以","。但是"])
        a=local.replace("@",orig)
        b=local.replace("@",use)
        if r.random()<.32:
            return clean(phrase)+edits(a,b)+clean("。"+stem+"。")
        return clean(phrase+context)+edits(a,b)+clean(p(["。","，再检查一下。","，是什么原因？","，我再试试。"]))
    good,bad=p(MISC)
    if q>.92:
        return clean(phrase+p(["他说的是","名字写成","原文就是","这里要写","请保留","笔误是"])+bad+"。")
    before,after=p([("我觉得","有问题"),("这个","要改一下"),("关于","的内容"),
        ("当前","是什么"),("昨天的","还没确定"),("想了解更多","的情况"),("仔细看一下","的变化"),
        ("明天的","怎么样"),("这边的","需要注意"),("这里的","很重要"),("提到了","和其他方面"),
        ("我们在研究","和成本的关系"),("实际","还需要跟进"),("看看","有没有异常"),("","已经变了")])
    pool=source.get(good)
    if pool and r.random()<.62:
        before,after=p(pool)
    if dev:
        phrase=p(["能不能请你看看","刚接到通知，","原来想问问","有位同学说","至于"])+phrase
    return clean(phrase+before)+edits(bad if r.random()<.75 else good,good)+clean(after+"。")


def said(r,dev,source):
    p=r.choice
    lead=p(LEAD)
    head=p(OTHER if dev else INTRO+OPEN)
    tail=p(ENDINGS+FOLLOW)
    mode=r.randrange(12)
    if mode<4:
        line=p(source)
        k=r.randint(2,min(len(line)-3,12))
        if r.random()<.35 and k>=5:
            idx=r.randint(1,k-2)
            lead+=line[:idx]
            line=line[idx:]
            k-=idx
        head,tail=line[:k],line[k:]
    elif mode<6:
        head=p(PRONOUN+LINK)
    elif mode==6:
        head+=p(ADVERBS)
    gap=p(HES)
    first=head
    if mode==7:
        first+=p(["呢","那个","的","了","能","个","这个","去","在","是","要","有","我","还","就是","好像","他","可能","给","把"])
    elif mode==8 and len(head)>3:
        # Prefix followed by a revised expansion. Only additive, no shifts in polarity.
        x=r.randint(2,len(head)-1)
        head=head[:x]+p(["先","今天","再","现在","还是","其实","这边","马上"])+head[x:]
    elif mode==9 and len(head)>=4:
        first=head[:-1]+p(["的","地","得","在","是","想","还","哎","啊","呃","呢"])
    abandoned=first+gap
    if mode>=10 or r.random()<.15:
        abandoned=first[:r.randint(2,len(first))]+p(HES)+abandoned
    if r.random()<.10 and len(head)>=3:
        abandoned+=p(["额","饿","那个","这个","嗯","啊","就是","呃","诶","嗯那个"])+p(["。","，",""])
    return clean(lead)+drop(abandoned)+clean(head+tail+p(["。","吧。","","。","，你觉得呢？","。"]))


def redirect(r):
    p=r.choice
    verb,options=p(ATTR)
    a,b=r.sample(options.split(),2)
    intro=p(["出发前","晚上","下周","我想","我希望","他们要","会场这边","干脆","你打算","我们还是","咱们先","我要","这次先","请你","直接",""])
    cue=p(["不对","我说错了","说错了","口误","我是说","啊不","哦不","噢不","不对不对","我说的是","应该是"])
    if r.random()<.32:
        return clean(intro+verb+a+p(["不对，"+verb+b+"也不对。","，别"+verb+b+"。",
                                     "，还是"+verb+b+"？","不对，"+verb+b+"也不合适。",
                                     "。后来"+verb+b+"。","，他说"+verb+b+"。"]))
    return clean(intro+verb)+drop(a+p(["，","。",""])+cue+p(["，","","，"])+verb)+clean(b+p(["。","，没问题吧？","就行了。"]))


def contrast(r):
    p=r.choice
    verb=p(["觉得","计划","希望","说","同意","打算","想过","表示"])
    a=p(ENDINGS)
    head=p(PRONOUN)+verb
    return clean(p(LEAD)+p([head+a+"，"+head+p(ENDINGS)+"。",
          head+a+"。"+a+"的目的是"+p(FOLLOW)+"。",
          head+"今天去，"+head+"明天也去。",
          "记得"+a+"，"+a+"的时候注意安全。",
          "你问我"+a+"吗？"+a+"也不容易。",
          "我说的是"+p(NOUN)+"，这和"+p(NOUN)+"不一样。",
          "别把"+p(NOUN)+"和"+p(NOUN)+"混在一起。",
          "请照着念，"+head+"，"+head+p(FOLLOW)+"。"]))


def aligned(work,part):
    """Keep only natural ASR fragments removable by one unambiguous crop.

    Preserve all unrelated ASR errors. Never learn to delete novel words
    from an unmatched transcript or hallucinate missing content.
    """
    from difflib import SequenceMatcher
    rows=[]
    for x,y in load(work,part):
        a=clean(x)
        tokens=[t[0] for t in a]
        b=split(y)[0]
        # Match from the end to keep the second, complete take.
        seq=SequenceMatcher(None,tokens[::-1],b[::-1],autojunk=False)
        for tag,i,j,u,v in seq.get_opcodes():
            start=len(tokens)-j
            end=len(tokens)-i
            if tag!="delete" or not 2<=j-i<=18 or end>=len(tokens):
                continue
            old=tokens[start:end]
            match=SequenceMatcher(None,old,tokens[end:end+len(old)],autojunk=False)
            if old[:2]!=tokens[end:end+2] or match.ratio()<.72:
                continue
            for t in a[start:end]:
                t[2:]=[DELETE,""]
        if any(t[2]==DELETE for t in a) and len(a)<116:
            rows.append(a)
    return rows


def produce(work,part,seed,count,real):
    dev=part=="dev"
    path=work/"mt5"/(part+".tsv")
    r=Random(seed)
    source=clauses(path)
    examples={key:[phrase.split(key,1) for phrase in source if key in phrase] for key,_ in MISC}
    for x in real:
        yield x
        for _ in range(12 if not dev else 0):
            yield clean(r.choice(LEAD)+r.choice(OPEN)+"，")+x
    for _ in range(count):
        q=r.random()
        if q<.42:
            row=said(r,dev,source)
        elif q<.73:
            row=term(r,dev,examples)
        elif q<.82:
            row=redirect(r)
        elif q<.90:
            row=contrast(r)
        elif q<.96:
            row=intentional(r)
        else:
            row=clean(r.choice(source)+"。")
        if r.random()<.28:
            other=clean(r.choice(source)+"。")
            row=other+row if r.random()<.55 else row+other
        if 3<len(row)<=144:
            mask=r.choice([0,0,0,0,.12,.65,1])
            for token in row:
                if r.random()<mask:
                    token[1]=""
            yield row
    yield from replay(path,seed+504,count//4,dev)


def examples(work,spec,audio):
    novel=configure(spec)
    seen=set()
    raw={part:aligned(work,part) if audio or part=="dev" else [] for part in ("train","dev")}
    seed=SEED+2400 if audio else SEED
    meta=dict(added=novel,aligned={k:len(v) for k,v in raw.items()},seed=seed,
              digests={k:hashlib.sha256((work/("break-"+k)/"asr.json").read_bytes()).hexdigest()
                       for k in raw if k=="dev" or audio})
    dev=list(distinct_rows(produce(work,"dev",SEED+1,2800,raw["dev"]),seen))
    train=list(distinct_rows(produce(work,"train",seed,18000 if audio else 54000,raw["train"]),seen))
    return dev,train,meta
