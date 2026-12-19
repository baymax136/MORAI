"""Second reference-head curriculum. Nonadjacent references, natural aliases and distractors."""
import random,re,sys
from collections import defaultdict
from pathlib import Path
from dataset19 import SEED,lexicon,h,Samples,backgrounds
from mentions19 import groups,INTRO,TAIL,GENERAL
from field19 import load


def phrases(s):
    return s.split('|')


LOCAL=phrases('来#跑一趟|她来的时候用的是#|#最近修过了|你说的那个#我买到了|发来的#还在桌上|我看了那个#的说明|今天主要想聊#这个问题|你听过#吗|我家旁边也有#|#现在怎么样啊|前几天跟你说起的#|想打听一下#|说到#，这回真是多亏了你|我查过#的资料|先把#记下来|我们到了#门口|刚从#回来|#这件事已经定下来了|说的就是这份#|麻烦把刚才提到的#找出来|上回的#还能用吗|看看#里面有什么|你进#的时候帮我问一下|听说#那边有消息|这个#是新的|接下来介绍#的情况|你帮我下载一个#|机房最近刚装了#|连#都开始更新了|去#的路上没几辆车|图上那个#在哪儿|平时到#得绕路|过几天去#看看|我刚整理了#|#的内容需要检查|#现在没人用吗|#看起来挺方便的|能把#借我一会儿吗|#怎么用我还不太懂|问一下#能不能搬走|我在手机上查到了#的详细介绍|我们决定讨论#|昨天讲到了#|#那几张图看不太清|这次用的是#')
ANCHOR=phrases('刚才提到的|上面提过的|我说的|就是那个|关于这个|接着讲|咱们再说一下|听你这么一说|回来还得去|我想问|还是那个|前面说的那个|你看这个|对了你来的时候|麻烦你再看一下|除了这些|再说|刚说的|我上次说的|我提到的|我说那个|刚说到|之前那份|哦你说这个|具体那个|刚问的|那套|那个|这个|再打开那个|上次那本|原来那个|刚刚讲的|刚才说的')
MIDDLE=phrases('我这两天一直在外面出差|都快放假了还没说什么时候回去|这次是我和几个同事一起去的|小区门口最近在修路|你别着急啊|稍等一下我看下手机|我看照片拍得挺清楚的|周末正好有时间|我问了一下负责接待的人|昨天报名的人很多|这样的话大家都能看清楚|东西还有点多我得再跑一次|今天天气倒挺好的|我这边听得见|前两天去看过情况还可以|实在不行周一再联系|刚才临时有个电话|你等我把笔记翻出来|后来换了一批人负责|不清楚现在还有没有|怎么说呢我有点记不住了|这个过程其实很简单|大家先听我把话说完啊|我挺喜欢这个地方的|今天的内容讲得比较多')
CONTRAST=phrases('简称|一般只说|我自己习惯叫|平常说的那个|不要展开写|这里只说|统一简称|别和另外那家混了|对面那一家是|另外半边|并排那座|它旁边是|之前是|另外一份|老的那个|街对面还有|同名的那个|恢复原先的|我朋友那个|还有一份|不过他就写|他说的其实是另一个|另外说到|隔壁的|前一个叫|这几个字别改|别把这个写成|注意区分|这个是缩写|用简称就好|标题上只留|地图上简写为|我想写短点|当时说的是另一家|而另一个|原本就是|另外我还在研究|旁边那间')
FRESH=[
 ('智能 温湿度 铁路 地下 饮用水 无线 有线 通信 集中 生态 环境 道路 居家 工业 水位 室内 温度 消防 城乡 农村 小区 郊外 公共 城市 车载 电力 空气 车辆 校园 网络',
  '运行 数据 资源 信息 流量 预警 质量 设备 传感 网络 通风 采样 生态 路线 安全 音频 图像 温控 调度 服务 巡查 维修 监控 变频 智能 采集 冷却 绿化 噪声 计量',
  '监测 监控 维护 控制 指挥 发布 检查 预警 使用 管理 处理 分析 检测 评估 研发 调度 检修 监测 检验 设计 运行 改造',
  '器 模块 终端 中心 室 程序 设施 方案 记录 规程 手册 方法 报告 清单 平台 小组 系统 装置 设备 网络 站 日志 机房 指南 数据表 专题报告'),
 ('老城 沿海 水库 西郊 市区 社区 旅游 文化 新区 城北 开发区 城南 户外 本地 乡村 车站 海边 青少年 成人 儿童 地方 农业 县级',
  '自助 培训 就业 旅游 农业 农产品 劳动 交通 图书 教育 滑雪 活动 生活 规划 健身 展览 运动 木工 民俗 农贸 电动 物资 水上 文化 生态',
  '服务 设备 体验 充电 信息 培训 办事 管理 管理 查询 咨询 登记 研究 开发 维护 营销 历史 维修 探索 交流 考试',
  '区 营地 站点 协会 公司 中心 展厅 档案室 办公室 网点 站 所 大厦 市场 大厅 研究所 办事处 馆 场地 基地 园 入口 处 说明 资料 名单'),
 ('校园 家用 便携 商用 人工 全自动 数字 电子 多功能 自助 现场 集中 手工 自动 车间 工厂 家庭 通用 智能 综合',
  '数码 办公 初级 中文 机械 水质 路径 家具 照明 影像 摄影 绘图 音响 监控 遥控 防潮 消毒 保温 音乐 冲洗 影音 视频 印刷',
  '设备 设计 器材 资料 模拟 操作 施工 识别 加工 维修 编程 采集 课件 设备 使用 绘制 培训 展示 诊断 分析 共享',
  '说明书 装置 图纸 手册 软件 教材 工具 图谱 清单 器材 说明 箱 系统 工作室 培训班 操作台 体验馆 设备 课程 车间 服务站 指南 目录 资料库')
]


def curate(work,root,total=138000):
    terms,idx,variants=lexicon(work,root)
    rng=random.Random(SEED+581)
    p,R=rng.choice,rng.random
    dest=work/'long'
    gen=Samples(dest,'context')
    alphabet=groups()
    novel=[[part.split() for part in z] for z in FRESH]
    nouns=[w for w,n,pos in terms if 2<=len(w)<=4 and n>=9 and pos in ('n','ns','vn','nt','nz')]
    phrases0=[w for w,n,pos in terms if 5<=len(w)<=12]
    homonyms=defaultdict(list)
    for word in nouns:
        homonyms[idx.read(word)].append(word)
    pairs=[]
    for values in homonyms.values():
        if len(values)>=2:
            for u in values[:8]:
                for v in values[:8]:
                    if len(u)==len(v) and sum(a!=b for a,b in zip(u,v))==1:
                        pairs.append((u,v))
    base=backgrounds(work)
    roots=[v for v in base if 8<=len(v)<=24 and re.fullmatch('[一-鿿]+',v)]
    examples=load(work/'text-context/examples.json')['train']
    # None of the fine-tune validation examples may be an exact input/answer seen in pretraining.
    seen=set(load(work/'text-context/registry.json')['train'])
    other=set(load(work/'text-context/registry.json')['valid'])
    for split,n in (('valid',5200),('train',total)):
        while len(gen.splits[split])<n:
            if R()<.18:
                if split=='train':
                    x,m,at=p(examples)
                    gen.add(split,x,m,at,'replay')
                continue
            mode=rng.choices((0,1,2),[46,41,13])[0]
            lo,mid,hi,frames=p(alphabet)
            t=R()
            if t<.43:
                w=''.join(p(g) for g in p(novel))
            elif t<.67:
                w=p(lo)+p(mid)+p(hi)
            elif t<.77:
                w=p(phrases0)
            elif t<.90:
                w=p(nouns)+p(nouns)+p(hi)
            else:
                w=p(nouns)
            alt=None
            if (mode==2 or not mode and R()<.24):
                if R()<.41:
                    w,alt=p(pairs)
                    a=next(i for i,(z,v) in enumerate(zip(w,alt)) if z!=v)
                else:
                    a=rng.randrange(len(w))
                    if w[a] not in idx.p:
                        continue
                    alts=[v for v in variants[idx.p[w[a]][0]][:30] if v!=w[a]]
                    if not alts:
                        continue
                    alt=w[:a]+p(alts)+w[a+1:]
                b=a+1
            if (int(h(w)[:6],16)%17==1)!=(split=='valid') or not 2<=len(w)<=13:
                continue
            negative=''
            if alt is not None:
                subgroup='spelling' if mode else 'collision'
                if not mode:
                    negative=p(CONTRAST)
            else:
                if len(w)<5:
                    continue
                k=rng.randint(2,min(len(w)-2,8))
                a=rng.randint(1,len(w)-k-1)
                b=a+k
                alt=w[:a]+w[b:]
                subgroup='gap'+str(k)
                if not mode:
                    subgroup=rng.choice(['alias','alias','contrast','intact','intact','independent','neighbor','common','compete'])
                    if subgroup=='alias':
                        alt=p([w[:2],w[-2:],w[:3],w[-3:],w[:4],w[-4:]])
                    elif subgroup=='contrast':
                        negative=p(CONTRAST)
                    elif subgroup=='intact':
                        alt=w
                    elif subgroup=='common':
                        if idx.words.get(alt,0)<6:
                            alt=p([w[:2],w[-2:],p(nouns)])
                    elif subgroup=='independent':
                        alt=p(nouns)
                    elif subgroup=='neighbor':
                        alt=p((w[:2]+p(hi),p(lo)+w[-2:],w[:1]+p(nouns)+w[-2:]))
                    elif subgroup=='compete':
                        negative=p(CONTRAST)
            first,second=rng.sample(LOCAL,2)
            if R()<.35:
                first=p(frames)
            if R()<.28:
                second=p(frames)
            if R()<.16:
                first=p(GENERAL.split('|'))
            if R()<.32:
                second=p(ANCHOR)+'#'+p(('怎么样','还在吗','在哪里','我看过了','什么时候能用','我找不着了','呢','是什么时候的','你知道吗','能借用吗'))
            sep=p(('。','。','，','。','；','，','？','！'))
            glue=''
            if R()<.51:
                glue=p(MIDDLE if R()<.72 else roots)+sep
            if R()<.14:
                glue+=p(('旁边还有','我们正好路过','后来谈到了','他们还给我看了一下','你上次提到的'))+p(nouns)+p(hi)+sep
            fore=R()<.58
            first=p(INTRO)+first
            second=glue+negative+second
            left=first.replace('#',w if fore else alt)+sep
            s=left+second.replace('#',alt if fore else w)+p(TAIL)+p(('。','。','？','。','！',''))
            if len(s)>93 or s.count('#'):
                continue
            a1,a2=first.index('#'),len(left)+second.index('#')
            i,j=(a1,a2) if fore else (a2,a1)
            at=(i,i+a,i+b,i+len(w),j,j+len(alt)) if mode else ()
            y=s[:j]+w+s[j+len(alt):] if mode else s
            if {h(s),h(y)} & (seen if split=='valid' else other):
                continue
            gen.add(split,s,mode,at,subgroup)
    gen.finish()


if __name__=='__main__':
    assert __debug__
    curate(Path(sys.argv[1]),Path(sys.argv[2]))
