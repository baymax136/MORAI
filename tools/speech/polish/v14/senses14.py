"""Bidirectional sense families. The cues describe a sense, never a reference utterance.
Editing additionally requires a learned score. Missing or competing evidence abstains.
"""
from collections import defaultdict
import re

BANK="""
码头:渡船 轮船 泊位 货船 港口 轮渡 乘船 货轮 岸边 靠岸 登船 船票|马头:马背 鬃毛 缰绳 骑手 马尾 马匹 骏马 骑马 马鞍 奔跑
公元:世纪 纪年 朝代 历史 西历 王朝 年代 建国 元年 年间|公园:散步 游玩 大门 草坪 绿化 湖边 跑步 小区 遛弯 游客
异物:卡住 喉咙 眼睛 取出 掉进 清理 进入 鼻腔 堵塞 混入 异常|义务:责任 履行 承担 公民 法律 教育 权利 劳动 有偿 法定
刑事:犯罪 诉讼 案件 检察官 判决 辩护 犯罪 律师 拘留 责任|形式:表现 表达 组织 主义 内容 会议 书面 艺术 灵活 多种
行驶:车辆 司机 车速 高速公路 卡车 开车 限速 货车 汽车 公里 匀速 减速|形式:表现 表达 书面 会议 内容 艺术 多种
公示:名单 公告 评选 栏 结果 录取 评审 张贴 候选 获奖 中标 任前|公式:计算 数学 推导 代入 化简 物理 面积 定理 函数 方程 代数
穴位:针灸 推拿 按摩 经络 刺激 按压 拔罐 经脉 人体|学位:硕士 博士 授予 学历 学士 学校 毕业 研究生 证书
部署:集群 云端 软件 服务器 测试 环境 应用 上线 发布 配置 容器 系统 安装 作战|部属:上级 指挥官 下级 将军 将领 训斥 他的 部队 手下
场地:比赛 训练 运动 租用 婚礼 演出 排练 室内 布置 场馆 篮球 活动 足球|产地:水果 原料 茶叶 进口 品种 原材 生产 咖啡 生长 农产品
权力:滥用 监督 掌握 机关 行政 行使 赋予 执法 制约 国家|权利:公民 合法 义务 享有 保障 维护 侵犯 受教育 自己的
名医:针灸 医院 治病 诊断 问诊 医术 擅长 医生 坐诊 患者|名义:代表 公司 以他 以我 个人 组织 借用 冒用
中指:右手 左手 指甲 手套 食指 无名指 拇指 手掌 戒指|终止:合作 协议 提前 合同 运行 进程 执行 劳动 服务
技艺:木工 演奏 舞蹈 雕刻 绘画 手工 精湛 工匠 高超 传承 刺绣|记忆:大脑 回忆 童年 失去 深刻 恢复 衰退 学习 模糊
限制:人数 客流 访问 上限 速度 权限 最大 流量 次数 长度 数量 容量 时长|闲置:房屋 资源 店铺 房产 空房 仓库 长期 转卖 空地 二手
试剂:化学 实验 试管 溶液 反应 试纸 药品 瓶装 检测 样本|事迹:英雄 感人 先进 故事 光荣 事迹报告 人物 榜样 宣传
行李:托运 箱 旅行 机场 打包 携带 安检 登机 寄存 提取|行礼:鞠躬 敬礼 礼仪 敬意 老师 双手 低头 仪式
反映:居民 问题 群众 情况 诉求 意见 报道 现象 真实 地方|反应:化学 灵敏 速度 过敏 刺激 迅速 剧烈 连锁 症状 迟钝
录音:麦克风 语音 声音 设备 播放 录制 文件 通话 听写 耳机|绿荫:树下 夏天 树叶 乘凉 阳光 浓密 绿树
成员:团队 项目 小组 家庭 协会 加入 队伍 名单 会议 社团|乘员:车内 驾驶 飞机 船舶 飞船 车辆 机舱 客机
井口:水井 油井 矿工 井盖 井水 矿井 钻井|进口:出口 关税 国外 海关 贸易 商品 报关 入境
油箱:汽车 加油 汽油 柴油 燃油 车子 漏油 容积|邮箱:地址 邮件 收件 登录 验证 发送 绑定 密码 垃圾邮件
报到:新生 入职 开学 登记 学校 现场 手续 准时 上班|报道:新闻 电视 采访 媒体 记者 直播 媒体消息 报纸
书架:书房 书籍 书店 图书馆 书本 书桌 放书 木制 书柜 书刊|暑假:放假 暑期 夏天 开学 寒假 作业 假期 旅游
意向:合作 签约 购买 初步 投资 求职 客户 就业 志愿|意象:诗歌 文学 创作 象征 艺术 诗人 诗中 古诗
启用:功能 账号 系统 权限 设备 设置 模式 模块 软件 正式|起用:人才 教练 球员 干部 新人 演员 队员
实物:照片 商品 样品 收到 展示 现金 物品 比对 模型 与图片|食物:吃 饮食 食品 营养 冰箱 餐厅 保鲜 健康 烹饪 中毒
诗人:诗歌 创作 李白 杜甫 唐代 古代 作品 诗词 诗句 文学|私人:个人 财产 住宅 飞机 账号 物品 车库 领地 医生
失误:比赛 工作 造成 操作 疏忽 致命 判断 发生 低级|事物:发展 变化 本质 新鲜 周围 客观 认识 规律
原件:复印件 身份证 证书 文件 携带 材料 查验 护照 合同 证件|元件:电子 电路 电阻 电容 焊接 芯片 主板 故障 零件
公式:数学 推导 计算 运算 方程 代数 函数 几何 物理|公司:员工 经理 招聘 企业 上班 业务 注册 股东 入职
发票:报销 开具 税务 购物 收据 专用 财务 抬头 电子票据|发飘:头晕 轻飘 走路 身体
修养:个人 道德 文化 素质 文明 品德 礼貌 艺术 提升|休养:身体 生病 术后 假期 住院 医院 康复 病情 静养
作业:老师 布置 学校 学生 完成 练习 数学 写完 批改 家庭|昨夜:凌晨 星辰 昨晚 昨天 暴雨 天亮 整晚
志愿:填报 高考 录取 专业 报考 第一选择 考生 服务 活动|支援:前线 救援 抗灾 紧急 增援 物资 医疗队 灾区
支付:付款 现金 微信 订单 手机 金额 账单 扫码 银行 费用|制服:警察 校服 穿着 服装 保安 穿上 换上 衣服
圆形:直径 面积 周长 半径 图案 形状 边缘 圆心 画出|原型:设计 产品 测试 界面 开发 人物 早期 小说 版本
地址:收货 住宅 网页 住址 邮寄 网址 服务器 街道 填写 邮编|地质:岩石 勘探 地层 地球 调查 矿产 断层 地震
代价:付出 昂贵 牺牲 成本 后果 值得 高昂|代驾:喝酒 司机 酒后 开车 回家 平台 车辆
电源:插座 供电 电压 开关 电池 插头 电缆 断开 充电 电脑|店员:商店 顾客 营业 收银 货架 介绍 询问 结账
实验:化学 物理 仪器 试剂 科学 数据 观察 研究 结果 样本|食盐:做饭 加入 调味 食用 适量 咸味 厨房 克
记录:内容 会议 保存 聊天 数据 查询 删除 过程 通话 文字|纪录:世界 打破 刷新 历史 最高 比赛 创下 奥运
园区:产业 科技 工业 入驻 企业 建设 开发区 高新|冤屈:平反 洗清 申诉 蒙受 法院
"""
def load():
    pairs=defaultdict(list)
    for row in BANK.strip().splitlines():
        fields=[v.split(':') for v in row.split('|')]
        for (a,c),(b,d) in (fields,fields[::-1]):
            if len(a)!=len(b):raise ValueError(a)
            pairs[a].append((b,tuple(c.split()),tuple(d.split())))
    return dict(pairs)
PAIRS=load()
CANDIDATE=re.compile('(?=('+'|'.join(sorted(PAIRS,key=lambda k:-len(k)))+'))')

BOUNDARY=re.compile(r'[\n。！？；!?;]')
LITERALS=re.compile(r'名字|姓名|原话|原文|照着写|原样|人名|地名|叫做|叫作|字形|读音|拼音|发音|是说|成语|怎么写|怎么读|写法|还是|区别|翻译|笔名|代号|保留|姓氏|[“”"‘’《》「」\x60]')
def held(a,b):
    """Hold out both directions of one quarter of sense families from paired templates."""
    from hashlib import sha256
    return sha256(''.join(sorted((a,b))).encode()).digest()[0]%4==0

def cues(left,right,yes,no):
    left=BOUNDARY.split(left)[-1][-16:]
    right=BOUNDARY.split(right)[0][:16]
    def value(bank):
        return max((1+min(3,len(w)-1)+int(w in left[-5:] or w in right[:5])
                    for w in bank if (w in left or w in right)),default=0)
    return value(yes),value(no)

def tag(left,right,a,b,source,target):
    positive,negative=cues(left,right,target,source)
    if a in left+right or b in left+right or LITERALS.search(left+right):return '辨义引述'
    if positive and negative:return '辨义冲突'
    if positive>=2:return '辨义相合'
    if negative>=2:return '辨义原合'
    return '辨义未知'

def candidates(text):
    if LITERALS.search(text):return
    for m in CANDIDATE.finditer(text):
        a=m[1]
        i,j=m.span(1)
        left,right=text[:i],text[j:]
        possible=[]
        for b,source,target in PAIRS[a]:
            kind=tag(left,right,a,b,source,target)
            if kind=='辨义相合':
                possible.append((b,kind))
        if len(possible)==1:
            b,kind=possible[0]
            yield i,j,b,kind
