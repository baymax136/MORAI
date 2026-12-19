"""Train references and edits in both directions. Independent words, no test corrections."""
from collections import Counter,defaultdict
from pathlib import Path
import random,re,sys
from dataset19 import lexicon,backgrounds,SEED,h,Samples

# Three-part compound families, then independent clauses. The same clauses occur
# with complete, clipped, misheard and legitimately shortened names.
DOMAINS=[
('市立 市区 中心 国际 现代 郊区 西山 金海 白云 城北 小区 社区 海滨 区域 综合 滨河 大众 国家 少年 青年 儿童 大型 西南 新城 城市 古镇 乡村 农村',
 '文化 科普 蔬菜 美术 体育 文物 科技 体育器材 图书 花卉 垃圾回收 环境监测 家政 车辆检测 旅游 会议 交流 农贸 农业 冰雪 水上运动 水产 摄影 自然资源 绿化 就业 报刊 规划 艺术',
 '中心 资料馆 展示厅 交易市场 馆 培训基地 研究所 管理处 办事处 接待室 活动室 服务大厅 展览馆 示范点 销售部 园区 服务站 工作室 体验区 大楼 办公室 分部 场馆',
 '我现在就在#东门|原定在#碰头|那个#还营业吗|去#怎么换车|上次去过#了|拐过去能看到#|街对面是#|#里有个小卖部|带孩子到#玩|听说#搬家了|我打算先去#看看|#那边人多吗|#周末开不开|这个#怎么样|离#还有多远|带我到#吧|找了半天才找到#|她在#上班|#的电话找一下|#出来往南走|下次直接到#|#有没有停车位'),
('全自动 智能 便携式 微型 高速 太阳能 家用 商用 电动 无线 电子 自动 多功能 数字 移动 双向 小型 迷你 老式 智慧 新式 户外 机械 人工 遥控',
 '加湿 温度 低温 热水 冷水 应急 电源 水质 备用 门禁 会场 监控 数据 通讯 语音 气压 交通 环境 视频 液压 网络 光纤 声音 数控 图像 光学 信号 风力 无线电 车载 广播 防水',
 '调节器 传感器 控制面板 清洗器 保护罩 接头 记录仪 遥控器 存储卡 连接线 发射器 开关 温度计 分析仪 管理系统 显示装置 报警器 架子 转换器 支架 接收器 采集设备 控制台 处理模块 检测设备',
 '昨天订了台#|家里那台#坏了|给我看看这个#|谁会修#啊|网上那款#多少钱|你把#拿过来|这台#没有电了|仓库里有#|试试看#能否启动|别碰#|拿#干什么|上回装的#怎么样|你找的#是不是这个|把#放到箱子里|先把#接上|柜子里有个#|#的外包装呢|#好像接触不良|麻烦拿下#|#一直有杂音|#从哪里拿的|#现在还有货吗'),
('新生 学校 机构 小组 班级 产品 技术 部门 项目 年度 月度 会议 员工 入职 出差 市民 建设 家庭 农村 住房 质量 维修 服务 志愿者 医院 车间 单位',
 '培训 年终 招聘 安全 采购 需求 使用 竣工 环保 信息 应急 接待 报名 日常 施工 巡检 出入 实习 考勤 设备维护 外出 报销 操作规范 物资 发放 入库 流程 资产',
 '登记表 资料 说明书 介绍信 手册 调查表 操作指南 明细表 申请书 管理办法 记录本 规划书 统计表 检查报告 工作方案 联系单 审核单 备忘录 文件 材料 参考书 通知 记录单 计划书',
 '他正在填写#|#的封面很好看|帮忙找一下#|麻烦把#拿过来|#还没弄好|今天收到了#|#好像丢了|我手上这份#是旧的|那份#有点问题|请问#在哪里下载|我已经看完#了|#需要签字吗|你把#打印出来|#要盖章吗|先把#放桌上|#是哪天写的|这个#我还得用|打开#看一下|你读过#没有|昨晚整理了一下#|#缺了两页|#好像写错了'),
('全国 本地 海外 全省 社区 家庭 校园 区域 春季 秋季 假期 夏季 全市 国际 民间 年度 世界 亚洲 企业 工人 学校 中国 公益 周末 学生 冬季',
 '羽毛球 书法 科技创新 建筑设计 汉语 地理 摄影 阅读 面试 舞蹈 长跑 游泳 美术 歌唱 电竞 音乐 烹饪 厨艺 跳绳 数学 街舞 网球 足球 棋艺 魔术 模型 民俗 公共安全 消防知识',
 '巡回赛 培训班 公开课 交流会 比赛 联赛 邀请赛 总决赛 颁奖典礼 文化节 体验活动 训练营 讲座 挑战赛 展览 嘉年华 开幕式 高峰论坛 研讨会 选拔赛 兴趣班 大会',
 '#什么时候举行|每年都去参加#|听说#推迟了|想报名#|#的通知你收到了吗|把#的照片找出来|看过上次的#吗|欢迎参加#|#就在今天|今天讨论#的安排|这次#挺有意思|是谁组织的#|关于#还有点事|正在准备#的节目|#还有名额吗|去#记得带水|有个#要办|#报名已经截止了|去年的#很有意思|#的流程是什么'),
('手工 家常 风味 现烤 老式 传统 招牌 自制 本地 特制 香辣 特色 经典 新鲜 原味 奶香 手打 脆皮 清淡 家乡 祖传 农家',
 '核桃 芝麻 绿豆 红豆 蛋黄 肉松 香菇 牛肉 红糖 花生 芒果 蔬菜 番茄 莲子 玉米 牛奶 蓝莓 土豆 奶油 咖啡 海盐 草莓 桂花 巧克力',
 '蛋糕 馅饼 小面包 点心 冰淇淋 饼干 面包 酥饼 甜品 汤圆 月饼 糕 水饺 糯米糕 馒头 麻花 小吃 三明治 饮品 煎饼 千层饼',
 '给我来份#|这盘#是谁点的|他们家的#挺好吃|买点#带回家|#挺受欢迎|刚刚看到有#|我上次尝过#|还有#吗|剩下的#帮忙打包|#刚卖完|隔壁店在卖#|想吃#了|我昨天做了点#|#是我最喜欢的|你尝尝这个#|给我留点#|回去带点#|#会不会太甜|#拿到了没'),
]
GENERAL=('说起那个#|你说的#是怎么回事|刚才说的是#|我最近在了解#|#的事已经讲过了|仔细想想#的问题|'
         '我记得提过#|上次说到#|你还记得#吗|说说#吧|经常碰到#|听说过#没有|#是什么|讲的是#|'
         '好像跟#有关|再看看#|麻烦查一下#|#你知道吗|他想问问#|正好聊到#|这里提到了#|'
         '我听到的词是#|#这个词怎么读|我忘了#的意思|我关心的是#|上回就遇到过#|今天的主题是#|'
         '能介绍下#吗|你刚才提到的#|我对#比较熟悉|#要怎么解释')
INTRO=('','','','','哎，','我觉得','总之','刚刚','哦对，','那个，','后来','你听我说，','好，','其实','那么','我想起来了，','嗯，')
BETWEEN=('','','','','','现在','你看，','然后','正好，','不过，','可是','我问一下啊，','对了，','还有啊，','之前','有空的话，','嗯，','顺便问一句，')
TAIL=('','','','','，行吧','，这是怎么回事','，我等会过来','，我看到了','，麻烦了','，好的','，刚才忘说了','，谢谢','，咱们再聊聊')
DIFFER=('另外那个是','隔壁的','只写','注意区别','跟这个不同，','简称','简写就是','别跟这个弄混，','对比一下，','不是同一个，','另一个叫','他们家的是','这个同音词呢，','平时就说','就叫','另有个','后来简称','旧的叫','本来叫','我说的不是这个，','不要改，','而且有个名字很像的，')


def groups():
    return [(a.split(),b.split(),c.split(),d.split('|')) for a,b,c,d in DOMAINS]


def fill(work,root,size=78000):
    terms,index,variants=lexicon(work,root)
    rng=random.Random(SEED+21)
    pick=rng.choice
    gen=Samples(work,'context')
    domain=groups()
    source=backgrounds(work)
    dictionary=defaultdict(list)
    normal=[]
    for word,n,pos in terms:
        if len(word)>=3:
            dictionary[min(len(word),9)].append(word)
        if n>=3 and 2<=len(word)<=4 and pos in ('n','vn','l'):
            normal.append(word)
    near=defaultdict(list)
    for word in normal:
        near[index.read(word)].append(word)
    # A naturally occurring mention used either verbatim or in an independent clause.
    natural=[]
    for s in source:
        options=[]
        for i in range(len(s)):
            for k in range(min(6,len(s)-i),1,-1):
                key=s[i:i+k]
                if index.words.get(key,0)>2:
                    options.append((len(key),i,key))
                    break
        if options:
            k,i,w=pick(sorted(options,reverse=True)[:4])
            natural.append((w,s[:i]+'#'+s[i+k:]))
    general=GENERAL.split('|')
    def render(s,t):
        return s.replace('#',t)
    def spelling(w):
        options=[]
        for i,c in enumerate(w):
            if c in index.p:
                choices=[v for v in variants[index.p[c][0]][:24] if v!=c]
                if choices:
                    options.append((i,choices))
        if not options:
            return None
        p,cs=pick(options)
        return p,p+1,w[:p]+pick(cs)+w[p+1:]
    for split,count in [('valid',max(size//24,2400)),('train',size)]:
        while len(gen.splits[split])<count:
            left,mid,right,templates=pick(domain)
            r=rng.random()
            x,y=rng.sample(templates,2)
            if r<.40:
                w=pick(left)+pick(mid)+pick(right)
                if rng.random()<.15:
                    w=pick(mid)+pick(right)
            elif r<.65:
                w=pick(dictionary[rng.randint(3,9)])
                x,y=rng.sample(general,2)
            elif r<.82:
                w,x=pick(natural)
                y=pick(general)
            elif r<.97:
                w=pick(normal)+pick(normal)
                if rng.random()<.56:
                    w+=pick(right)
                x,y=rng.sample(general,2)
            else:
                background=pick(source)
                if (int(h(background)[:6],16)%17==1)==(split=='valid'):
                    gen.add(split,background,0,(),'natural')
                continue
            if not 2<=len(w)<=12 or (int(h(w)[:6],16)%17==1)!=(split=='valid'):
                continue
            if rng.random()<.17:
                x=pick(general)
            if rng.random()<.14:
                y=pick(general)
            mode=rng.choices([1,2,0],weights=[36,20,44])[0]
            if len(w)<4 and mode==1:
                mode=2
            contrast=False
            if mode==2 or mode==0 and (len(w)==2 or rng.random()<.18):
                alt=spelling(w)
                if not alt:
                    continue
                a,b,short=alt
                contrast=mode==0
                category='sameSound' if mode else 'literal'
            else:
                k=rng.randint(2,min(8,len(w)-1))
                a=rng.randint(1,len(w)-k-1) if k<=len(w)-2 and rng.random()<.74 else pick([0,len(w)-k])
                b=a+k
                short=w[:a]+w[b:]
                category='gap'+str(k)
                if mode==0:
                    q=rng.random()
                    if q<.29:
                        short=w
                        category='intact'
                    elif q<.50:
                        contrast=True
                        category='contrast'
                    elif q<.73:
                        cut=rng.randint(2,min(4,len(w)))
                        short=pick([w[:cut],w[-cut:]])
                        category='shortForm'
                    elif q<.88:
                        short=pick([pick(left)+w[-2:],w[:2]+pick(right),pick(normal)])
                        category='other'
                    else:
                        short=pick([w+'项目','新'+w,w+pick(right)])
                        category='adjacent'
            forward=rng.random()<.68
            end=pick(['。','。','。','？','！','，','，','，','；','、',' '])
            center=pick(BETWEEN)
            if rng.random()<.14:
                center+=pick(('我有点忘了。','今天有点忙。','好久没见了。','下次再说吧。','她刚下班。','天气挺好的。','先停一下啊。','不着急，','等我想一下，','我问过了，','也没什么，'))
            if contrast:
                center+=pick(DIFFER)
            t1,t2=(x,y) if forward else (y,x)
            v1,v2=(w,short) if forward else (short,w)
            first=pick(INTRO)+t1
            second=center+t2
            prefix=render(first,v1)+end
            sentence=prefix+render(second,v2)+pick(TAIL)+pick(('。','。','？','！',''))
            if not mode:
                gen.add(split,sentence,0,(),category)
                continue
            i,j=first.index('#'),len(prefix)+second.index('#')
            start,target=(i,j) if forward else (j,i)
            gen.add(split,sentence,mode,(start,start+a,start+b,start+len(w),target,target+len(short)),category)
    gen.finish()


if __name__=='__main__':
    assert __debug__
    fill(Path(sys.argv[1]),Path(sys.argv[2]))
