"""MORAI 0.3 supervised data. Public training split and reproducible synthetic edits only."""
from pathlib import Path
import random
import re

from balance import rows as replay
from codec import DELETE
from focus import clean, edits, lexicon, SLOTS, CONTEXTS

# Domain vocabulary. Ambiguous readings also have explicit literal contexts below.
TERMS = """
方式 方试 方事
附件 付件 附建
播放 播方 波放
显示 显视 显是
客服 客副 克服
页面 页免 夜面
重新 从新 重心
名称 名成 明称
需求 需球 需求
网关 王关 网官
备份 被份 背份
电子版 电字版 电子办
脚本 角本 脚笨
服务 服物
系统 系同 细统 系桶
登录 登陆
设备 设被
界面 借面 截面
语音 雨音 羽音
语音输入 语音输如
分段 分短 分断
自动 字动 自懂
反馈 反溃 返溃
连接 链接 连街
服务器 服务期 服务区 服物器
应用 应拥 因用
文件 文建 蚊件
信息 信西 信希
按钮 案钮 按扭
重试 同时 从时 重示 重是 重新 重拾 虫是 虫试 红视 充实 同事 重置
启动 起洞 期动
最大 最打 最达
间隔 间各 间革
端口 断口 端扣
版本 版奔 本版
提取 题取
超时 超市 超十
设备 设辈
屏幕 平幕 屏木
速度 速渡
语言 语严 语研
合并 和并
权限 全线 权限 全县
日志 日记 日治
接口 借口
加密 加蜜
共享 共想
下载 下栽
托管 拖管
延迟 颜迟 延吃
签名 千名
文件夹 文件加 文件家
部署 部暑 布署
项目 项幕
数据 数具 数剧
格式 各式
图标 图表 图彪
快捷键 快结键 快捷健
同步 同部 同布
路径 路净
浏览器 流览器 浏览气
识别 时别 实别
模型 模形 磨型
时间 时见
远程 远成
视频 视屏
编辑 编缉
回滚 回棍
标点 标典 标店
标记 标计
表单 表丹
打印 打应
搜索 搜所
发票 发飘
快递 快弟
会议 会意
报销 暴销 抱销
审批 申批
通知 通之
确认 确任
延续 延序
保留 保流
合同 合童
笔记 笔迹
密码 密马
进度 进渡
任务 认务
配置 配制
计划 记划
菜单 菜丹
订单 订丹
快照 块照
相册 相测
进程 进成
代理 带理
账号 帐号 账好
地址 地止
仓库 仓酷
开源 开原
管理 管里
鼠标 鼠彪
公章 工章
维修 维休
字体 字题
""".strip()

# Shared positive and negative neighbourhoods with the same observed form.
CONTRAST = {
 "服务器": ("@的端口 @宕机 云@ 远程@ 检查@的负载 这台@ @内存 @进程 @报错 @磁盘 @访问失败 更换@ @的网络 @硬盘 升级@ 数据库@ @节点", {
    "服务区":"在@停车 路过@ 高速@ 离@还有 @休息 @的加油站 @的洗手间 @附近 @吃点东西 最近的@",
    "服务期":"@到了 @结束 @满 合同的@ 免费@ @还有 @续费 @延长 @从今天 仍在@内"}),
 "重试": ("@次数 最大@ @频率 @策略 @间隔 @上限 自动@ 手动@ @三次 再@ 失败后@ @机制 断开后@ 多@几次 禁用@ 允许@ 连续@ 请求失败再@",{
    "重置":"@密码 @手机 @账户 @设备 @路由器 @设置 @网络 @出厂 恢复并@ 一键@",
    "同时":"@进行 @处理 @打开 @还 @支持 @使用 @发送 @登录 与此@ 可以@ @更新 @播放 @接收",
    "重新":"@试试 @初始化 @设置 @登录 @启动 @运行 @安装 @连接 @再来 @改 @打开",
    "重视":"应该@ 很@ @安全 不太@ @这个问题 引起@ 值得@ 更加@ @发展 @教育",
    "同事":"老@ @说 @也 一个@ 和@商量 @一起 通知@ 请@帮忙 @发了",
    "重拾":"@信心 @爱好 @希望 @梦想", "充实":"内容很@ @一下 过得很@"}),
 "连接": ("@断开 @失败 @中断 @超时 @不上 无线@ 网络@ 蓝牙@ 建立@ 重新@ 设备@ 数据库@ 外部@ 长@ @错误 @请求 启动@",{
    "链接":"打开@ @点不开 复制@ @地址 超@ @过期 @跳转 下载@ 邀请@ 分享@ 点击@ 网页@ 原文@ @发给 收藏@ 短@ 网盘@"}),
 "超时": ("响应@ 访问@ 连接@ 请求@ @时间 @限制 @重试 @报错 操作@ 等待@ 显示@ 遇到@ 支付@ 验证码@",{
    "超市":"去@ @买 @门口 逛@ @生鲜 @购物 @营业 新开@ @优惠 @有货 家门口的@"}),
 "日志": ("错误@ 调试@ 程序@ 查看@ 后台@ 运行@ 故障@ 系统@ @文件 @级别 @报错 分析@ 记录@ 导出@ 审计@ 服务器@ @路径 @目录 @内容",{
    "日记":"写@ 过去的@ 她的@ 私人@ 那本@ @里写着 学生@ 我的@ @本 读完@ 翻开@"}),
 "登录": ("@界面 @账号 @后台 重新@ 验证@ 扫码@ @密码 @失败 @网站 @成功 用户@ 授权@ 自动@ @系统 点击@",{
    "登陆":"台风@ 沿海@ 抢滩@ 海上@ @岛屿 部队@ 飓风@ @地点 船只@ 海岸@ 敌军@"}),
 "配置": ("@文件 网络@ @项 用户@ 数据库@ 硬件@ 修改@ 检查@ 环境@ 导出@ 加载@ 读取@ 默认@ 基础@",{
    "配制":"@酒精 @清洁剂 @试剂 需要@药 @溶液 @比例 @药液 手动@溶剂 @饮品"}),
 "权限": ("访问@ 管理员@ 用户@ 读取@ @不足 @设置 申请@ 写入@ 文件@ @被拒绝 拒绝@ 账号@ 提升@ 开通@ 限制@ 保存@ 管理@ @控制",{
    "全线":"铁路@ @通车 @施工 @封闭 @贯通 地铁@ 高速@ @开通 道路@ @改造",
    "全县":"@人民 @学校 @都 @发放 @学生 @范围"}),
 "接口": ("调用@ @文档 @返回 @延迟 测试@ 开发@ @地址 @响应 @请求 @调用 @参数 访问@ 数据@ @超时 对接@ @的返回值",{
    "借口":"找@ 别再找@ @太多 都是@ 不需要@ @而已 什么@ 都有@ 并非@ 不要用@"}),
 "语音": ("@识别 @播报 @输入 @录制 @按钮 @转写 @消息 @通话 @助手 @降噪 支持@",{
    "语言":"开发@ 外国@ @课程 @学习 母语和@ 编程@ @教育 这门@ @模型 多种@ @设置"}),
 "表格": ("导出@ @的列 @样式 电子@ 插入@ 做成@ 生成@ @的内容 @格式 填好@ 这个@ 文档里有@ @和图表 @统计",{
    "表哥":"我的@ @的车 @在 @家 我@ 他@ @上班 @回来 见到@ 我有个@ @打电话"}),
 "图标": ("应用@ 桌面@ @大小 工具栏@ @的颜色 @按钮",{"图表":"数据@ 统计@ 生成@ @标明 这张@ @显示"}),
 "客服": ("在线@ @人员 联系@ @电话 @中心 人工@",{"克服":"@困难 @障碍 需要@ @恐惧 @不足"}),
 "重新": ("@部署 @安装 @加载 @编译 @登录 @启动 @设置 @播放",{"重心":"工作@ @不稳 @偏移 保持@ 降低@", "从新":"@的地方 @建 @手开始 @加坡 @版本"}),
 "格式": ("文件@ @不对 @化 @不支持 调整@ @错误 转换@",{"各式":"@各样 @商品 @菜品 @各色"}),
 "设置": ("@页面 系统@ 默认@ @选项 恢复@ @里 @界面",{"设备":"外接@ 连接@ 这台@ @管理 @需要 @离线 测试@ 更换@ @重启 @连接 蓝牙@ 重置@ @型号"}),
 "笔记": ("云@ 做@ 记@ @软件 会议@",{"笔迹":"核对@ 他的@ 亲笔@ @鉴定"}),
}
# Unambiguous technical neighbours with named units and user-facing controls.
EXTRA = {
    "最大":"@重试 @连接数 @次数 @上限 @容量 @值 @速度 @长度 @尺寸",
    "间隔":"刷新@ 重试@ @时间 采样@ 检查@ @设置 时间@",
    "端口":"@号 监听@ @被占用 服务@ 外部@ @设置 网络@",
    "版本":"当前@ 软件@ @号 @更新 稳定@ 旧@ 新@ 开发@",
    "识别":"语音@ @率 @效果 @结果 @完成 @错误 文字@ @速度",
    "数据":"@库 导入@ 导出@ 备份@ 恢复@ @丢失 上传@ @分析",
    "公章":"盖@ @印迹 加盖@ @的文件 @和签名",
    "维修":"上门@ @费用 @人员 @师傅 设备@ 返厂@",
    "自动":"@发送 @保存 @同步 @更新 @下载 @切换 @加载 @播放",
    "文件":"@夹 上传@ @名 保存@ 临时@ @位置 打开@ 删除@",
    "输入":"@框 @法 @内容 @设备 语音@ @完成",
    "播放":"@音乐 @视频 @暂停 @速度 停止@ @按钮",
    "按钮":"@颜色 发送@ 录音@ @位置 点击@ 右侧的@ @图标",
    "语音输入":"手机@ 在线@ 本地@ @体验 @按钮 @功能",
    "应用":"打开@ @商店 @启动 @列表 关闭@ @程序 @安装",
    "显示":"@屏 @效果 @器 @设置 @比例 @内容 @时间 是否@",
    "附件":"邮件@ 发送@ @列表 查看@ 上传@ 下载@ @丢失",
    "电子版":"@发给 @文件 @合同 生成@ 导出@",
    "方式":"登录@ 支付@ 连接@ 快捷@ @不变 输入@",
    "名称":"文件@ 用户@ 修改@ 项目@ 更改@",
    "保存":"自动@ @位置 @文件 @记录 @草稿 @路径 点击@",
    "测试":"@结果 @用例 压力@ 单元@ 回归@ @环境 @阶段",
    "需求":"用户@ @确认 产品@ @评审 项目@ @文档",
    "软件":"@版本 安装@ @更新 下载@",
    "报销":"@清单 @流程 提交@ @申请",
    "时间":"超时@ 等待@ 响应@ @限制 执行@",
}
BLOCK = set("帐号 设备 全线 重视 配制 链接 登陆 服务期 服务区 日记 语言 全县 同时 同事 从事 重新 充实 重拾 重置 重心 从新 借口 超市 表哥 会议 回忆 相应 缓冲 调式 自体 起动 记录 纪录 帐号 部属 调适 介面 检察 设置 本版 图表 克服 各式 音频 笔迹 时间 软键 分之".split())


def dictionary():
    table, _ = lexicon()
    for line in TERMS.splitlines():
        good, *bads = line.split()
        table[good] = sorted(set(table.get(good, [])) | {w for w in bads if w != good and len(w) == len(good)})
    return {k:v for k,v in table.items() if v}


def patterns():
    return {**{k:pos.replace("/", " ") for k,(pos,_) in CONTEXTS.items()},
            **EXTRA, **{k:pos for k,(pos,_) in CONTRAST.items()}}


def surround(rng, s, dev):
    left = ("如果有空帮我核实一下 昨晚他们提到 下午麻烦再检查一遍 那么现在说到 以后需要特别留意" if dev else
            "我发现 帮我再看看 目前 看来 需要 先处理一下 上次说到 刚才讨论了 对方提到 能不能 麻烦 请检查 请留意 默认 现在 最近 之前 另外 同时 你那边的 有个问题， 关于 咱们的 用户反映 有时候 这边 本地的 其实 前几天 说到 上面写着 有人提到 针对 假如 我看了看 请问 我没有说要 先不要改")
    right = ("可能出了点问题。 是否顺利呢？ 还要继续处理吗？ 过会儿再看。" if dev else
             "还要检查。 怎么办？ 要注意。 能找到吗？ 没什么问题。 是什么意思？ 能用了吗？ 好像还不行。 今天怎么了？ 还有谁知道？ 有没有必要？ 。 了吗？ 行不行？ 对不对？ 有变化吗？ 丢了。 ，你看一眼。 是否正常？ ，暂时别改。 好像一直有问题。 ，先查清楚原因。 以后再调整。 在哪儿？ 还需要吗？ ，别动其他的内容。 有什么限制？ 又失败了。 一直没有变化。 也很重要。")
    return (rng.choice(left.split()) if rng.random()<.82 else "")+s+rng.choice(right.split())


def phrase(rng, word, bad, pat, dev):
    # Interleave genuine and erroneous readings. Use the same surface string
    # across multiple senses and across both punctuation conditions.
    native = CONTRAST.get(word, ("", {}))[1].get(bad)
    correct = word
    if native and rng.random()<.46:
        correct = bad
        pat = native
    elif rng.random()<.22:
        bad = word
    if pat and (native or rng.random()<.72):
        text = rng.choice(pat.split())
    else:
        text = rng.choice("请核对@ 对@的看法 @ 这个@ 新的@ @的情况 @的内容 有没有@ 关于@ @还有疑问 @方面 使用@ 确认@ 调整@ @相关的事情 @怎么处理 更换@ 一个@ 这份@".split())
    frame = surround(rng, text, dev)
    return edits(frame.replace("@",bad),frame.replace("@",correct))


REPAIRS = SLOTS[:-1]+[
 ("菜单/文件名/标题/字号/图标/按钮/提示区域/选项","设为 选 换成 改为 改成 调成 设成 用","白色 红色 亮黄色 蓝色 紫色 深灰色 淡青色 银灰色 黑色 金色 深绿色"),
 ("聚会/开工/聚餐/参观/报名/集合","改在 放在 约在 推迟到 定在 调整到 挪到 安排在 改到","周一 周二 周三 周四 周五 周六 周日 星期一 星期二 星期三 星期四 星期五 星期六 星期日"),
 ("明天/早上/等下/晚上/今天/中午/下班以后","打算吃 想要 想吃 买 喜欢 订 拿 带 要 选 喝","果汁 牛奶 咖啡 饺子 鸡蛋 豆腐 桃子 草莓 汽水 沙拉 面包 小米粥 曲奇"),
 ("这次/明天/当班的/项目的/联系的/值班的","负责人是 先找 安排 选 联系 通知 请 告诉 上报给","老郑 小王 杨工 陈姐 吴老师 孙同学 朱经理 刘主任 张师傅"),
 ("请/现在/这批/材料/货物/它们/样本","寄到 运到 送到 移到 挪到 放在 放到 转到 交给","一楼 二楼 楼下 门外 窗边 柜子 桌上 楼顶 大厅 后院 前台 外面"),
 ("手机/电脑/这次/画布/文档/这页","设成 调成 选 改成 改为 选择 采用 用","深色模式 浅色模式 自动模式 竖屏 横屏 宋体 楷体 细体 中文 英文 日文 简体 繁体"),
]
INTENT = [
 "我们今天需要","我的意思是","我有一个建议","现在我想","我还得再想一想","先等一下","我刚才在说","他接到电话以后",
 "有个事想请教你","这件事情","是这样","下周开会","请尽快","你能不能","帮我确认一下","大家可以","我比较担心",
 "如果你觉得","请问一下","之前讨论的","我的问题","进入页面之后","考虑一下","当我说话时","我这里有个问题",
]
EMPHASIS = "小心 慢点 注意 不要动 不要删 加油 好的 谢谢 快点 等一下 别慌 稳住 非常重要 真好 先停一下 千万别点 我不同意 再说一遍 别忘了 不可以 不行".split()
CUE = "不对 不对 不对 我说错了 说错了 口误 哦不 噢不 啊不 等等还是 应该是 我是说 等一下还是 改一下 不对不对".split()
PROTECTED = [
 "请不要把@理解为让你操作。","不是说@不对，我是说还没考虑好。","如果@不对，就别再试了。",
 "你的@是不是不对？","他说@不对，让我们仔细核实。","@不对的话怎么办？","我没有说要变更@。",
 "不要动@，也不能直接提交。","这个@不对，别照着做。","不允许自动更新@，必须先问过我。",
 "我本来准备选@，现在还没想清楚。","他们问我@应该是什么样子。","我的意思是@先留着。",
 "他说错了一个字，没让你动@。","不要把@删除，也不要替我发消息。","@很重要，重要的事情说三遍。",
 "先看看@，看看@现在还有什么变化。","保留@是对的，对，原样保留就行。","你计较的是@，@我已经考虑了。",
]


def repair(rng):
    nouns, verbs, choices = rng.choice(REPAIRS)
    s, v = rng.choice(nouns.split("/")), rng.choice(verbs.split())
    a,b = rng.sample(choices.split(),2)
    if rng.random() < .16:
        unit=rng.choice("台 张 件 份 盒 箱 组 杯 支 条 把 包".split())
        a,b = [x+unit for x in rng.sample("两 三 五 八 七 十 十二 六 4 5 6 7 15 20".split(),2)]
        s, v = rng.choice(["一起","打算","一共","现在","共"]),rng.choice(["要","买","留","订","拿","寄","选"])
    left=rng.choice(["","再把","请把","今天","刚才说的","明天","先","再","让他们把","如果可以就把",""])+s+v
    tail=rng.choice(["。","，其他都不动。","，就这样。","，操作前先问我。","，可以吗？","，别自动发送。","，暂时不用处理。","好了。","就行。","就够了。"])
    if rng.random()<.26:
        return clean(left+a+rng.choice(["和","还是","或者","，还有","，第二个"+v,"，另一个"+v,"，对，另外一项"+v,"，不是"])+b+tail)
    cue=rng.choice(CUE)
    if a.endswith("色") and rng.random()<.15:
        cue="对"
    sep=lambda:rng.choice(["，","，","","。"])
    newverb=rng.choice([v, v, v, "", "", "是", "改成"])
    if cue=="对" or "还是" in cue:
        newverb=v
    restart = a+sep()+cue+sep()+newverb
    return clean(left)+[[x,y,DELETE,""] for x,y,*_ in clean(restart)]+clean(b+tail)


def restart(rng, ready):
    if rng.random()<.32:
        x=rng.choice(EMPHASIS)
        return clean(rng.choice(["","我再强调一下，","请记住，","他又喊了两次，"])+x+rng.choice(["，","。","！"])+x+rng.choice(["！","。","，听到了吗？"]))
    if rng.random()<.45:
        before=clean(rng.choice(["","接下来，","另外，","还有，","好的，"]))
        part=rng.choice(INTENT)
        repeated=clean(part+rng.choice(["，","。",""]))
        body=clean(part+rng.choice(["先处理这个问题。","再解释一下。","是不是应该缓一缓？","等到下班再讨论。","怎么继续呢？","有空的时候聊一聊。"]))
    else:
        text=rng.choice(ready)
        start=rng.randrange(max(1,len(text)-12))
        length=rng.randint(3,min(len(text)-start-1,13))
        before=clean(text[:start])
        repeated=clean(text[start:start+length]+rng.choice(["","，","。"]))
        body=clean(text[start:])
    return before+[[x,y,DELETE,""] for x,y,*_ in repeated]+body


def generate(path, seed, count, dev=False):
    rng = random.Random(seed)
    lex,ctx=dictionary(),patterns()
    pairs=[(g,b,ctx.get(g)) for g,bads in lex.items() for b in bads
           if b not in BLOCK or b in CONTRAST.get(g,("",{}))[1]]
    alternative=[p for p in pairs if p[1] in CONTRAST.get(p[0],("",{}))[1]]
    plain=sorted({line.split("\t")[2].strip() for line in Path(path).read_text("utf8").splitlines() if line.count("\t")>=3})
    plain=[s for s in plain if 18<=len(s)<=68 and not re.search(r"[{}<>@/]",s)]
    for _ in range(count):
        row=[]
        for idx in range(rng.choice([1,1,1,2,2,2,3,4])):
            mode=rng.random()
            if mode<.51:
                part=phrase(rng,*rng.choice(alternative if mode<.17 else pairs),dev)
            elif mode<.68:
                part=repair(rng)
            elif mode<.79:
                part=restart(rng,plain)
            elif mode<.86:
                part=clean(rng.choice(PROTECTED).replace("@",rng.choice(list(lex))))
            elif mode<.94:
                n=rng.randint(1,60000)
                template=rng.choice(["编号是 %05d，另一个编号不能改。","端口调整为 %d，重试次数保持原样。","我没有把 %d 说成一百。","时长为 %d 秒，别把它改成分钟。","v3.0.%d 不需要重新安装。","这个订单总价是 %d 元。","不要删除 %d 条记录，也不要直接发布。"])
                part=clean(template%n)
            else:
                part=clean(rng.choice(plain))
            if row and row[-1][-1] in ("。","？","！") and rng.random()<.35:
                # Teach discourse cues with varying preceding topics and lengths.
                row[-1][-1]+="\n"
                part=clean(rng.choice(["另外，","接下来，","还有一个问题，","最后，","接着，","关于下一项，","换个话题，","除此之外，","下面说说",""] ))+part
            row.extend(part)
        if not row or len(row)>144:
            continue
        drop=rng.choice([0,0,.04,.1,.3,.5,1])
        for t in row:
            if rng.random()<drop:
                t[1]=""
        yield row
    yield from replay(path,seed+2,count//4,dev)
