"""Second-stage supervised tasks. Only reads the public text split supplied by the trainer."""
import random
from codec import BLANK, DELETE, split
from corpus import CONFUSIONS, examples

# target | equal-length acoustic confusions | relevant context | context favouring the literal.
# The same observed words can be correct or wrong in different surroundings.
SENSES = """
服务器|服务期 服务区 服务其 服物器|磁盘空间不足 机房断电 远程运维 后台数据异常 计算机网络 重启失败 节点掉线 内网迁移 数据库故障|高速路上 新车保养 道路救援 售后合同 休息站 车辆加油 道路交通 客服续费
登录|登陆 登路 登入|用户验证 忘记密码 身份验证 设备授权 输入验证码 管理员帐号 系统认证 网站首页 扫码 身份核验|台风预报 海军演习 自然灾害 海岸防御 军舰 靠近岛屿
连接|链接 连结 联接|网络异常 蓝牙信号不稳定 端口占用 数据库离线 套接字 断线排查 无线设备 长时间未响应|复制网址 文章地址 页面跳转 分享给朋友 二维码 新闻页面 下载文件
超时|超市 抄时 超十|接口请求 系统延迟 密码验证 网站太慢 订单支付 访问失败 数据传输 断开重连|蔬菜打折 购物车 生鲜促销 商场购物 买东西 门口营业 收银台
重试|重视 重置 重事 虫是 虫试 从事 重拾 同事|操作失败 请求失败 传输中断 信号不好 服务异常 尝试失败 连接断开 调用失败 请求超时|恢复出厂 换密码 风险管理 安全教育 人员管理 感到担心 老同学
日志|日记 日志 日制 日治|调试程序 应用报错 数据库故障 系统报错 排查问题 进程退出 设备异常 错误记录|私人生活 读书笔记 童年回忆 学生作文 个人隐私
消息|消习 消西 消息 消洗 消熄|系统通知 即时通讯 手机响了 收件箱 微信提示 群聊 聊天软件|
版本|板本 版笨 版夲|正式发布 下载好了吗 程序升级 内部测试 安装包 更新记录|
程序|成序 程续 乘序|电脑开机 界面卡死 窗口 黑屏 操作系统 代码|
参数|参树 参书 餐数 参属|调试接口 运行程序 性能实验 调用模型 请求设置 配置文件|膳食计划 工作餐 员工食堂
配置|配制 配至 佩置|系统选项 路由器 服务进程 访问策略 电脑硬件 运行环境 网络地址|溶液浓度 药品制作 试剂比例 酿造
接口|借口 界口 接扣|后台服务 程序开发 网络协议 设备连接 代码联调|没有理由 撒谎 推卸责任 迟到
缓存|缓村 缓冲 换存 缓成|网页刷新 过期内容 数据同步 静态文件 清理临时数据|汽车碰撞 挤压测试 减速带
权限|全线 权线 全限 全县|访问申请 共享空间 用户分组 审批流程 系统角色 管理账号|高速公路 行政区划 施工通告
部署|部属 布署 部暑|生产环境 软件更新 云端运行 发布计划 测试机器|部队作战 训话
调试|调式 调适|软件错误 故障排查 运行代码 开发工具|音乐创作 情绪管理 曲调
同步|同部 同布 同步|云端 文件夹 网络盘 手机数据 日历记录|
识别|时别 十别 识遍|图像 文字 语音 音频 特征|
语音|语因 雨音 语言|麦克风 说话人 录制声音 音频波形 实时转写|外语教学 方言 语法词汇 编程入门 翻译课程
响应|相应 响印|请求 网络速度 页面卡顿 接口性能|相关规则 承担责任
协议|协义 谐议 协意|通信 数据传输 加密 合作签约|
合并|和并 河并 合病|版本控制 表单 两个分支 代码冲突 文档|
校验|效验 笑验 校艳|签名 请求格式 文件完整性 数据合法性|
加密|加秘 家密|隐私保护 文件安全 传输密钥|
路径|路劲 陆径|文件系统 保存位置 目录 查找资源|
按钮|按纽 按扭 暗钮|页面 控件 操作区 工具栏 单击|
功能|工能 公能|产品需求 新增特性 交互体验|
文档|文挡 文党|文件 编辑 在线写作|
反馈|反亏 返馈|客服 产品体验 用户建议|
输入|输如 输人|键盘 语音识别 密码|
输出|书出 输初|控制台 终端 音频设备|
设置|设制 涉置 设备|偏好选项 软件参数 管理界面|硬件 显卡故障 电脑维修
测试|测视 测式|软件开发 验收 版本质量|
格式|各式 格试|排版 文件要求 导出 表格|饭店 菜肴
说明|说名 说眀|文档 操作指南 产品介绍 文字描述 用途|
数据|数剧 数句 数居|统计 数据库 备份 图表 分析|口语 读诗 背诵
备份|备分 倍份|恢复 文件 电脑 文档|
字体|字题 自体 字体|字号 页面显示 文字效果 排印|医学 移植
图片|图骗 图篇 土片|相册 设计 照片 上传|
打印|打应 打印 达印|纸张 表格 办公室 文稿|
电子版|电子板 电子班|表格 文档 附件 合同 说明书|电路维修 焊接 电路图
错别字|错别自 错别子|语文 文稿 校对|
网速|网诉 网树|宽带 上网 下载|
网络|网洛 网路 往络|通信 信号 手机 无线|
保存|保村 宝存|修改 草稿 录入 备忘录|
通知|通之 同知|会议 出差 邀请|
设备|设背 涉备|硬件 电源 驱动|
地址|地止 地纸|导航 位置 网络|
文件|文见 文健|电脑 附件 压缩包|
用户|用护 用互|登录 账号 产品|
录音|录因 路音|麦克风 声音 采访|
发送|发宋 发颂 法送 发松|消息 邮件 聊天|
项目|项木 向目|开发 产品 周报|
启动|启洞 起动|程序 服务 设备|
界面|介面 届面 借面|页面 交互 操作|
间隔|间格 间各|时间 计划 重试 定时|
录入|路入 禄入|表单 资料 键盘|
代码|代马 代码 代吗|编程 工程 审查|
下载|下栽 下在|资源 安装包 网站|
定时|定时 定识 定食|系统 任务 后台|
表格|表哥 表阁|报表 统计 电子文件 单元格|亲戚 家庭聚餐 拜年
公章|工章 公张|合同 审批 文件|
报销|报消 抱销|公司 差旅 发票|
会议|会意 回忆|讨论 日程 参会人员|往事 照片 过去
合同|合童 合同 合桐|签约 双方 条款|
座位|坐位 座为|乘车 选票 影厅|
快递|快地 块递|物流 收件 签收|
维修|维休 为修|故障 家电 检修|
""".strip()


def lexicon():
    result = {good: list(bad) for good, bad in CONFUSIONS.items()}
    tasks = []
    for line in SENSES.splitlines():
        good, sounds, context, alternate = line.split("|")
        wrong = sorted({s for s in sounds.split() if s != good})
        if any(len(s) != len(good) for s in wrong):
            raise ValueError(good)
        result[good] = sorted(set(result.get(good, []) + wrong))
        tasks.append((good, wrong, context.split(), alternate.split()))
    return result, tasks


# Native and counterfactual uses. A slash separates short slot contexts.
CONTEXTS = {
    "服务器": ("重启@/这台@/关闭@的端口/升级@/给@装系统/@负载过高/@无法启动/@宕机了/云@/远程@/访问@/@的内存/迁移@/检查@状态/@的带宽/@的网络", "附近的@/进@加油/@吃饭/@停车/@休息/@的超市/@的洗手间/@到期/还在@内/延长@/路过@/约定的@"),
    "重试": ("自动@/失败后再@/重新@/能再@吗/@间隔/最大@次数/下次@时间/允许@/多@几回/立刻@/反复@/再@一次/稍后@/手动@/点一下@", "非常@/足够@/应该@/值得@/高度@/必须@这件事/要@安全/@密码/@账户/@设备/我的@/和@一起"),
    "超时": ("连接@/请求@/查询@/等待@/接口@/支付@/显示@/@设置/响应@/操作@/读写@/一直@/访问@/@后断开", "附近的@/逛@/去@/这家@/在@购物/@开门/大型@/连锁@/楼下的@"),
    "链接": ("分享@/复制@/下载@/网页@/点击@/发送@/短@/原文@/网址@/打开@/附件@/邀请@", ""),
    "连接": ("建立@/设备@/断开@/当前@/重新@/无法@/网络@/保持@/尝试@/恢复@/长@/蓝牙@/@失败/@超时/数据库@/@不上/@数据库", "复制@/邀请@/打开@/分享@/下载@/网页@/点击@/发送@/短@/原文@/这个@/那个@/临时@/发个@"),
    "登录": ("账号@/扫码@/邮箱@/用户@/授权@/密码@/重新@/@系统/@不了/@失败/@页面/@网站/无法@/远程@/免密@/退出@/单点@/验证@/自动@", "台风@/敌军@/沿海@/抢滩@/从海上@/开始@作战/在海滩@"),
    "日志": ("错误@/调试@/系统@/服务器@/导出@/查看@/运行@/后台@/报错@/异常@/保存@/访问@/操作@/分析@/应用@", "记录@/私人@/写@/他的@/旅行@/学生@/童年@/这本@/我的@"),
    "配置": ("更改@/系统@/@文件/默认@/环境@/加载@/参数@/硬件@/更新@/网络@/检查@/服务@/高@", "@溶液/@药水/@酒精/@饲料/@试剂/亲手@"),
    "消息": ("新@/系统@/发一条@/没有收到@/提示@/发送@/收到@/通知@/查看@/最近的@/聊天@/我的@/回复@", ""),
    "按钮": ("点一下@/隐藏@/弹窗的@/切换@/右侧的@/提交@/点击@/移除这个@/编辑@/关闭@/保存@/确定@/界面上的@/调整@大小/新增@/更换@颜色", ""),
    "权限": ("没有@/访问@/申请@/管理员@/分配@/检查@/打开@/查看@/@不足/默认@/设置@", "道路@畅通/交通@恢复/铁路@开通/@人民"),
    "语音": ("@听写/@输入/@消息/@播报/@通话/@转写/播放@/录制@/合成@/实时@","编程@/学习@/自然@/中文@/使用@/这门@/翻译@/切换@/开发@"),
    "表格": ("制作@/编辑@/打开@/填好@/合并@/@的行数/电子@", "我的@/这位@/给@打电话/亲@/他是我@/问问@")
}

STARTS = "明早 昨晚 下周 今天 周末 下班前 明天下午 有空时 返回后 吃完饭".split()
OWNERS = ["公司", "仓库", "学校", "办公室", "小组", "实验室", "工程部", "财务", "老师", "销售部", "主管"]
OPS = ["帮忙", "直接", "再", "先", "请", "还需要", "现在", "能不能", "麻烦", "我想", "记得", "我们需要", ""]
ENDING = ["。", "。", "，可以吗？", "，别动其他地方。", "，稍后告诉我结果。", "，还来得及吗？", "，先不要发出去。", "，我再看看。"]
SLOTS = [
    ("背景的配色/标签/展板/边框/封套/款式/门面/海报", "换成 改为 选用 选择 用 换为 调整为 设为", "灰色 橘色 白色 黄色 银色 天蓝色 青色 酒红色 藏蓝色 绿色 金色 紫罗兰色"),
    ("下一站/目的地/包裹/货物/快件/样品/这箱书/合同", "改到 寄往 寄给 寄到 发往 送到 运到", "杭州 武汉 北京 广州 深圳 天津 昆明 厦门 郑州 合肥 福州 哈尔滨 成都 南宁 贵阳"),
    ("团建/例会/面谈/培训/聚餐/讲座/出差/演讲", "约在 安排在 改到 定在 暂定 改为 调到 调整到", "周一 周二 周三 周四 周五 周六 周日 星期天 明年 下周 本周末 下个月 明天 后天"),
    ("餐厅/桌椅/包间/房间/航班/场地", "定在 安排在 选 订 约在 改成 换成", "楼上 楼下 角落 大堂 大门口 包厢 会议厅 新校区 花园 咖啡馆 食堂 餐厅 厨房"),
    ("老师/经理/联系人/收货人/代表/姓名/签名/负责人", "写 换成 找 改成 是 叫 填 选择 换为", "小周 小吴 陈经理 马老师 王师傅 李工 小赵 小张 刘先生 小王 小马 小徐 小李"),
    ("早餐/饮料/甜品/夜宵/主食/午餐/晚上/饮品", "带 买 喝 选 要 用 来 拿 吃 订 换成", "果汁 热茶 米饭 面条 热汤 牛奶 咖啡 奶茶 沙拉 烤鱼 面包 饼干 橙汁 冰水"),
    ("光标/这个图形/插图/标题/导航/文字/输入栏", "选 移到 改成 放在 放到 对齐到 挪到 选择 换成", "上方 下面 左上方 左侧 右侧 旁边 末尾 底部 顶端 中央 正中间 右边"),
    ("宣传册/照片/样本/首饰/包装盒/外形/版式", "改成 用 选 换成 改为 选择 设为 采用", "原图 缩略图 横向 纵向 横排 竖排 大号 小号 中号 圆角 矩形 正方形 菱形 简约风"),
    ("明早/晚上/这周/今天/后天/回家/有空/到时", "记得带 购买 收拾 整理 带上 先看 先买 拿上 要带 提醒我带", "文件夹 雨伞 证件 钥匙 水杯 复印件 手机 平板 车票 纸巾 工具 充电器 电脑"),
    ("人数/场次/数量/货物/礼物/书/票/订单/比例/尺寸", "设成 改到 改为 买 订 拿 调到 涨到 改成 寄 给 留 ", "两 三 五 八 九 十 十三 四 六 七 2 3 6 8 12 14 22 35 66")
]
CUES = ["不对", "说错了", "口误", "我是说", "噢不", "哦不", "啊不", "等一下", "等等", "不对不对", "应该是", "改一下", "不对", "不对", "说错了", "不对", "我说错了"]
LITERALS = ["不是要提交，先保存。", "说错了就重新录。", "我说的是现在，不是明天。", "我觉得这个判断不对。", "答案对不对还不清楚。",
            "这件事不对，你先等一下。", "他说得不对，应该给大家解释清楚。", "我不是这个意思。", "先别执行，也不要上传。",
            "这个颜色不对，请检查屏幕。", "如果地址不对，不能直接发货。", "刚才我没说错，麻烦保留这段。", "我们提到的不是一个意思。",
            "先写程序，再写报告。", "我说你说得不对，不是我说错了。", "现在和以后都不可以。", "不对，他说的是另外一件事。",
            "明明是三个人，不是两个人。", "数据有问题，不要更改原值。", "师傅，地址不对，麻烦先等一下。", "不要取消，不要取消！"]


def clean(text):
    words, marks = split(text)
    return [[w, m, BLANK, m] for w, m in zip(words, marks)]


def edits(text, target):
    row = clean(text)
    words = split(target)[0]
    if len(row) != len(words):
        raise ValueError("Unaligned replacement")
    for t, w in zip(row, words):
        if t[0] != w:
            t[2] = w
    return row


def revision(rng, dev=False):
    choose = rng.choice
    group = rng.randrange(len(SLOTS))
    nouns, verbs, values = SLOTS[group]
    a, b = rng.sample(values.split(), 2)
    verb = choose(verbs.split())
    prefix = choose(["请", "我想", "麻烦", "还是", "", ""]) if not dev else choose(["今天就", "到时把", "要不就"])
    if group == 9:
        unit = choose("台 杯 张 包 瓶 箱 盒 份 个 本 枚 袋 小时 分钟 次".split())
        a, b = a+unit, b+unit
    noun = choose(nouns.split("/"))
    subject = choose([noun, "", prefix, prefix+noun, choose(STARTS)+noun, "把"+noun, "给我", "我想", ""])
    left = subject + verb
    tail = choose(ENDING)
    label = rng.random()
    if label < .19:
        # Parallel facts are not restarts. Preserve both quantities and their scopes.
        return clean(left + a + choose(["，还有", "，他"+verb, "，不是", "，同时需要", "，另外再"+verb, "，明天再"+verb, "或者"]) + b + tail)
    if label < .28:
        return clean(choose(LITERALS))
    cue = choose(CUES)
    restart = choose(["", verb, verb, "", "是", "改成", left, "还是"+verb, verb, "", "改为"])
    if cue in ("等一下", "等等"):
        restart = "还是" + verb
    if restart == "是" and verb == "是":
        restart = ""
    p = choose(["，", "，", "。", "，", ""])
    erased = a + p + cue + choose(["", "，", "，", "。"]) + restart
    if rng.random() < .12:
        # Repeat the entire start of the sentence, including the subject.
        erased = left + a + p + cue + "，"
        b, left = left + b, ""
    noise = [[x, y, DELETE, ""] for x, y, _, _ in clean(erased)]
    return clean(left) + noise + clean(b+tail)


def lexical(rng, tasks, dev=False):
    choose = rng.choice
    good, bads, context, literal = choose(tasks)
    wrong = choose(bads)
    pos, neg = CONTEXTS.get(good, ("", ""))
    generic = ["请核实@","关于@的问题","之前谈的@","文档里写着@","能不能帮忙看看@","具体的@","重新检查@",
               "一般的@","还缺少@","查看@情况","我们检查过@","目前的@","我对@有个疑问","主要看@","关于@",
               "@的内容","遇到了@问题","需要@","可能是@有问题","我刚才看了@","@有变化吗"]
    if dev:
        generic = ["同样的@","另外还有@","那边提到了@","今天讨论的@","主要问题是@","具体说说@"]
    template = choose(pos.split("/")) if pos and rng.random() < .67 else choose(generic)
    alternative = bool(literal) and rng.random() < .38
    if alternative and neg:
        # Different alternative senses for the same good form are not interchangeable.
        literal_word = {"服务器":"服务区", "重试":"重视", "权限":"全线"}.get(good, bads[0])
        template = choose(neg.split("/"))
        if good == "服务器" and ("到期" in template or "延长" in template or "约定" in template or "内" in template):
            literal_word = "服务期"
        if good == "重试" and any(x in template for x in ("密码", "账户", "设备")):
            literal_word = "重置"
        if good == "重试" and "的@" in template:
            literal_word = "同事"
        if good == "重试" and "一起" in template:
            literal_word = "同事"
        wrong = literal_word
    target = wrong if alternative else good
    if not alternative and rng.random() < .24:
        wrong = good
    before = choose(OPS)
    if (alternative and not neg) or rng.random() < (.38 if template in generic else .18):
        hint = choose(literal if alternative else context)
        before = choose(["关于", "提到了", "刚才说到", "因为", "正在讨论", "先解决", "针对", "这里涉及"]) + hint + choose(["。", "，"]) + before
    after = choose(ENDING)
    if not alternative and not pos and rng.random() < .60:
        after = choose(["影响", "涉及", "关系到", "用来处理", "需要用于"]) + choose(context) + after
    src = before + template.replace("@", wrong) + after
    dst = before + template.replace("@", target) + after
    return edits(src, dst)


def focus_rows(path, seed, count, dev=False):
    rng = random.Random(seed)
    _, tasks = lexicon()
    for _ in range(count):
        row = []
        for _ in range(rng.choice([1, 1, 1, 2, 2, 3])):
            x = rng.random()
            if x < .58:
                row.extend(lexical(rng, tasks, dev))
            elif x < .94:
                row.extend(revision(rng, dev))
            else:
                row.extend(clean(rng.choice(LITERALS)))
        drop = rng.choice([0, .05, .12, .25, .65, 1.0])
        for token in row:
            if rng.random() < drop:
                token[1] = ""
        if len(row) <= 144:
            yield row
    # Replay older tasks to reduce forgetting. Same public text sources as 0.1.
    yield from examples(path, seed+2, count//2, dev)
