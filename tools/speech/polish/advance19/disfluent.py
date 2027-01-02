"""Construct synthetic interrupted and restarted speech.

The four inputs are the seed, the lexical lists from mix.py, this grammar
and the previous training split. No recordings, ASR outputs, evaluation
sentences, speaker identities, medical or financial data are read.
"""
from pathlib import Path
import random,sys,re
from collections import Counter
sys.path.append(str(Path(__file__).resolve().parent))
from mix import (Mix,NUMBERS,SOURCES,k,o,c,n,SAME,IMPLICIT,REPEAT,DIRECT,KEEP,
                 h,digest,load,save,annotate,render)

SEED=19002477
CONTEXT=(
    '要是说这个问题的话呢 那我的意见是这样的啊 我感觉就是像最近这种情况 咱们还是要考虑这个 对啊你们也知道 '
    '我们现在看到的就是 这个这个大家想一下啊 你们刚才说那个事儿啊 我我补充一点儿好不好 关于今天会议的内容吧 '
    '我们先我们先列几个方面 大家的意思我大概了解了 我我说的可能有点不太对 首先呢这个实际情况是 那不是都一样的呀 '
    '嗯这个我倒是没有想到 你们那边这个事情 嗯今天讨论的事儿啊 基本上我也是差不多的意见 你看哈从去年开始 '
    '啊当然这个不是重点 对对我我没有意见 这件事情我们在这儿说一下 要是说咱们做这个的话 那么关于工作这一块儿呢 '
    '老实讲我还真不清楚 其实呃就是咱们得考虑啊 包括今天大家也知道这个 现在是这样哈 我其实也是刚听你们说 '
    '哦我刚才忘记说了 你看是吧 然后就是说 在这种情况之下 我是这么觉得的啊 嗯有什么要求吗 嗯刚才就是说 '
    '主要跟你们讲一下这个 我说的这个呢怎么说呢 还有一个这个比较特殊的情况是 这事儿本来就不太好办 嗯大家都觉得挺好的 '
    '这个问题我们以后再讲 目前来看还是挺好的 具体情况咱们就先不展开了 嗯我们不是还有个安排吗 比如咱们说啊 '
    '大家说的我都记下来了 你看是不是还有一个事情 哦对就差这个了 那就是说我想强调一点 既然大家都有想法 '
    '咱们再核对一下这些信息 对我也觉得是的 还有一个办法就是 那其实还有一个问题啊 说句实在话啊 '
    '哦那咱们就接着说吧 这件事先听大家的意见 今天这个会准备得怎么样呢 这个呢我先说一下 你好我是来咨询的 '
    '呃这个我想问问你啊 你好我咨询一个问题行吗 还有个事情我没有弄明白 哈喽你好你还在听吗 哎您好麻烦你一下').split()
AFTER=(
    '大概也就是这个意思 大家觉得合不合适嘛 我们自己应该也可以解决这个问题 要说这个东西其实挺有用的 '
    '所以说呢这个事情还得想想 你们部门是怎么考虑的 哎我觉得挺好的呀 那基本上就没有什么问题了吧 '
    '因为大家也知道嘛现在这个情况 我是这么想的哈 你你们再看看还有什么就是 这件事情的话我觉得都可以 '
    '啊在这方面我们是有优势的 具体的事情还得你们自己沟通一下 咱就这个这个问题啊再聊一下 嗯具体细节那个我们再聊 '
    '然后呢还有一个事儿就是 我怕最后又搞不清楚 是吧我们能不能一起想想 对不对大家说 我说的可能不是特别准确 '
    '这是我要讲的这个第一点 然后还有第二点儿哈 我说得不太清楚你们可以补充 会不会这个就是不太方便 嗯好吧就这么定 '
    '呃他们都是这样弄的呀 那我们还得提前做好准备 你们觉得这个想法可不可行 那边应该也有在做这一块儿 '
    '不然的话大家都不太方便 对大概就是这个情况 之后的话呢我们再考虑一下 哎这个大家都知道的嘛 是不是啊你们 '
    '这就是我们当时想的那个事情 是吧我们可以这么做吧 嗯我主要是想说这个 嗯我大概讲这么多吧 '
    '你说这样行不行啊 诶行行谢谢你啊 然后到时候就可以开始了对吧 我是想问一下后面怎么操作 大概还要多久呢 '
    '嗯对我我知道了 嗯反正就是这几样吧 就就大概这么多啊 现在就是这么个意思 我这个这个描述可能比较啰嗦 '
    '嗯这块我还得再了解一下 可以这么理解吗 你记住了吗 那我就先这样了 嗯谢谢回头联系').split()
SUBJECT='咱们 我们 我 你 你们 他 她 他们 大家 那边 那我们 咱 那你们 这个部门 这边 公司 大伙儿 这批人 那几个同事 部门里面'.split()
GROUPS='商户 游客 同学 家庭 代表 项目 成员 小组 演员 供应商 选手 领导 员工 客户 队员 事项 环节 岗位 场地 面试官 班级 教师 单位 门店 工人 演出 小朋友 志愿者 家长 出租车 经销商 例子 方案 技术员 通知 学生'.split()
TITLES='运营 培训 教学 宣传 人事 客服 财务 行政 安全 设计 组织 销售 物业 生产 市场 学生 活动 采购 策划 管理 物流 设备 其他 服务 人员 技术 仓库 后勤 运输 市区 商场 接待 安排 时间 天气 价格 数量 质量 地点 名单'.split()

ACTIONS=[('坐','公交车 地铁 出租车 火车 大巴车 小汽车 动车 高铁 缆车 小火车 客车 班车 电梯'),
         ('去','运动场 会议中心 食堂 体育馆 展览馆 仓库 写字楼 博物馆 招待所 办公室 商务中心 便利店 酒店 餐厅'),
         ('做','海报 宣传片 登记表 记录表 统计表 计划表 接待工作 总结 准备工作 调查问卷 手工 培训 市场调查'),
         ('买','铅笔 矿泉水 礼品 小礼品 纸巾 面包 菜品 纪念品 购物袋 文具盒 奖品 荧光棒 零食 水果'),
         ('拿','名单 饮料 资料 电脑 设备 照片 文件 票据 瓶子 饼干 话筒 充电宝 报名表 硬盘'),
         ('开','会议 小会 例会 专题会 座谈会 发布会 讨论会 晚会 研讨会 总结会 班会 培训班'),
         ('看','电影 报告 材料 文档 资料 说明书 名单 电视 节目 杂志 新闻 视频 比赛 录像'),
         ('打','篮球 排球 羽毛球 网球 台球 乒乓球 电话 视频电话 电子游戏 足球 保龄球'),
         ('办','停车卡 借书卡 会员卡 积分卡 进门卡 通行证 入场证 手续 学生证 展会 交流会 活动')]
HES=('，呃，','，嗯，','，啊，','，呃','呃，','呃','，','，','，','嗯','啊','，那个，','，就是，','，也就是，','啊，','，嗯，嗯，','，呃，呃，','，就，','，这个，','，然后就是，')
INTROS=('','嗯','那','这样吧，','对，','我觉得','其实','像','还是','那个','就是说','好像','嗯，那个，','我说的是','比如说','那其实','就像','啊','我们这边这个')
TOUCH=('，','，','，','，','。','。','啊，','，然后，','，就是，','，那','，啊，','嘛，','吧，','，呃，')
MATCHES=('full','short','jab','phrase','extended','beneficiary','retrace','target','source','verb','topic','hedge','restated','interval','chain','connective','plural','predicate','stem','count')
CONTROLS=('report','repeat','list','question','parallel','conditional','exact','literal','emphasis','permission','history','neutral','similar','multiple','alternatives','quote','negation','time','natural','conversation')


def fold(seq,hold):
    cut=max(2,len(seq)//6)
    return seq[-cut:] if hold else seq[:-cut]


class Flow(Mix):
    def __init__(self,rng,valid):
        super().__init__(rng,valid)
        self.hold=valid
        self.begin=fold(CONTEXT,valid)
        self.end=fold(AFTER,valid)
        self.people=fold(GROUPS,valid)
        self.teams=fold(TITLES,valid)

    def compose(self,parts,mode=IMPLICIT):
        q=self.single
        prefix=q(self.begin)+q(TOUCH) if self.chance(.69) else ''
        if prefix and self.chance(.27):
            prefix=q(INTROS)+prefix
        suffix=q(TOUCH)+q(self.end) if self.chance(.72) else ''
        if suffix and self.chance(.16):
            suffix+=q(TOUCH)+q(self.back)
        if self.chance(.32):
            prefix+=q(INTROS)
        text,bounds=annotate([k(prefix),*parts,k(suffix+q(('。','。','。','。','？','！','，','')))])
        if mode==SAME:return mode,text,[KEEP]*len(text)
        return mode,text,bounds

    def ingredients(self):
        q=self.single
        v,heads=q(ACTIONS)
        name=q(fold(heads.split(),self.hold))
        return v,name,q(SUBJECT),q(self.people),q(HES)

    def restart(self,category):
        q=self.single;two=lambda seq:self.r.sample(seq,2)
        v,name,who,people,pause=self.ingredients()
        a,b=two(self.teams)
        pred=q(self.verb)
        noun=q(self.head)

        extra=q(('就','也','就是','然后','还要','需要','可以','可能','要','打算','准备','先','要不','还可以'))
        ref=q(('因为','比如说','如果','像是','像','对于','这个','他们的','至于','具体到','包括','咱们的','关于','就是'))
        mode=IMPLICIT
        if category=='full':
            early=who+q(('去','过去','就在','是','要去','好像要','会','需要','打算','准备','想','想要','先',''))+v
            true=who+q(('那时候','差不多是','开始的时候','到时候','出发的时候','说的是','我记得是','需要的话','有可能要','那个时候需要','是要','准备','等会儿','在那边','可以考虑','还是','从这边','回来的时候'))+v+name
            parts=[o(early+name[:1]),c(pause),n(true)]
        elif category=='short':
            stem=who+extra+v
            parts=[o(stem+name[:self.r.randint(1,len(name)-1)]),c(pause),n(stem+name)]
        elif category=='jab':
            parts=[k(who+extra+v),o(name[:1]),c(q(('，','，呃，','呃',''))),n(name)]
        elif category=='phrase':
            stem=q(('跟','给','把','在','到','向','整个','所有的','联系','通知','叫','安排','参加','带上','拿着','准备','准备好','需要'))+q((a,b,people))
            ext=q(('的负责人','的同事','里面的人','委员会','方面的负责人','协会','的那个领导','的工作人员','的名字','的时间表','的安排','的那个东西','的具体情况','这方面','这块','的进度','的这个事情'))
            parts=[k(who+extra),o(stem),c(pause),n(stem+ext),k(q(('联系一下','都记一下','问清楚','看看','再看一下','弄好','做好准备','确认一下','说说这个问题')))]
        elif category=='extended':
            adj=q(('统一的','新的','好一点儿的','好一些的','方便的','有用的','实用的','漂亮的','比较大的','简单的','很好的','小的','质量好的','正式的','有效的','这种','我们自己的','特别的','小一点的'))
            base=q(('准备一份','选一个','拿一个','做一个','办个','给个','买个','送个','挑一个','弄一套','发个','提供一个'))
            parts=[k(who),o(extra+base+noun[0]),c(pause),n(extra+base+adj+noun)]
        elif category=='beneficiary':
            base=q(('提供','安排','交给','给','帮','开通','联系','通知','转告','告诉','请','向','提醒'))
            word=base+q((a,b,people))
            tail=q(('办公室','部门','委员会','经理','家长','负责人','职工','的负责人','的相关人员','的领导','的老师','的代表'))
            phrase=word+tail
            parts=[k(who+extra),o(phrase[:-1]),c(pause),n(phrase),k(pred+'一下这个'+noun)]
        elif category=='retrace':
            scale=q(('数量','年龄','时间','距离','工资','职务','层次','水准','水平','地位','个头','个子','规模','场地','价格','面积'))
            more=q(('大一点','小一点','低一点','高一点','近一点','远一点','短一些','长一些','小一些','大一些','好一些','稍微高点儿','差不多','比较接近'))
            old=scale+q(('小','高','大','远','近','低','比较高','稍微高一点','小一点','大一点'))+'的'
            parts=[k(q(('你看有些','其实有一些','比如说有一些','我说的是','有一部分','我们要找','还有一些','像那些'))),o(old),c(q(('，不是说','，不，不是','，不是','，嗯不是','，不能说','，呃不是说'))),o(old),c(q(('，而是','，是说','，就说','，应该说是','，就是说','，我是说','，我是想说'))),n(scale+more+'的'),k(people)]
            mode=REPEAT
        elif category=='target':
            p=q(('给','请','跟','和','带','帮','让','通知','安排','告诉'))
            action=p+people
            other=q(('带','领','请','让','找','帮助','邀请','吸引','通知','跟','和','提醒'))
            if other==p:other='叫'
            parts=[k(who+extra),o(action),c(q(('','，呃，','啊','嗯','，','呃'))),n(other+people),k(q(('一起来','都过来','在一起','看一下','商量一下','也看看','参加一下','一起先','先'))+v+name)]
        elif category=='source':
            stem=q(('就是','原来是','原先是','听说是','我这边是','比方说','前面的是','你说那个','譬如','他们说是'))
            p=q(('我们家','他们家','我朋友','我们单位','我那个','我我','这边的那个'))
            parts=[k(stem),o(p),c(q(('就是','，就是，','，呃，','呃','啊，就是','，不是，','，说错了，'))),n(q(('我同事','我的同事','他同事','我朋友','我我同事','我同学','我同学家','那个老师','那个同学'))+'的'+q(('孩子','同事','朋友','小孩儿','家人','同学'))),k('也去'+v+name+'了')]
        elif category=='verb':
            stem=q(('需要','能','应该','可以','也可以','就要','最好','在这里可以','得'))
            firstverb=q(('受','被','给','把','用','向','跟','带','联系','通知','帮助'))
            proper=q(('吸引','引导','带动','帮助','提醒','邀请','拉动','联系','带领','带','让','组织','通知','劝','鼓励'))
            parts=[k(stem),o(firstverb+people),c(q(('，呃，','嗯','呃','，那个，','呃，'))),n(proper+people),k(q(('呢','吧','过来','一起来','一下','参加','报名','在这儿','一起','也过来')))]
        elif category=='topic':
            common=q(('这个','那个','咱们的','这方面的','咱们这个','我们的','他们这个','关于这个','涉及到的','关于咱们这个'))
            end=q(('的话','这一块儿','方面','的事情','这个问题','的情况','的问题','这一块','这个点'))
            parts=[o(common+a+end),c(pause),n(common+b+end),k(q(('，那咱们先定下来','，我再跟他们商量','，就让那边负责','，还得再看看','，就是这个情况','，那就说好了','，我来做','，那我们先这样','，还是问一下')))]
        elif category=='hedge':
            old=q(('最多','最大','最最','最先','最少','最好','最主要','最重要','主要','重点','比较'))
            other=q(('最好的','最重要的','最大的问题是','最好的那个','最合适的','最主要的','比较合适的','比较合理的','最可靠的','最有效的'))
            if other.startswith(old):old='最最'
            parts=[k(who+q(('觉得','想','认为','感觉','说的这个'))),o(old),c(q(('','','，呃，','呃','啊，'))),n(other),k(q(('办法','那个办法','方式','方法','做法','方案','就是这个','是这么办'))+'就是'+pred+'一下'+noun)]
        elif category=='restated':

            modal=q(('不太想','不愿意','不想','想','还是想','想办法','需要','一定要','可能要','就要','应该','可以'))
            guess=modal+v
            again=(modal[0] if self.chance() else '')+guess
            parts=[k(who+q(('可能','现在','其实','也','还是','都','也有点'))),o(guess+'的'),c(pause),n(again+name)]
        elif category=='interval':
            a=q(('三','四','五','六','七','八','九','十','十一','十五','二十'))
            b={'三':'四','四':'五','五':'六','六':'七','七':'八','八':'九','九':'十','十':'十一','十一':'十二','十五':'十六','二十':'二十一'}[a]
            unit=q(('个','家','位','种','组','批','对','名','条','次','门','支','套'))
            end=unit+people+'左右'
            parts=[k(who+q(('大概是','大约','大约有','一共大概','差不多有','大概需要','基本上是','应该是','大致有'))),o(a+end),c(q(('，','，呃，','，可能','，就是','，大概','呃'))),n(a+q(('到','至'))+b+end)]
        elif category=='chain':
            start=who+extra+v
            stop=start+name
            parts=[o(start[:self.r.randint(2,len(start))]),c(q(('呃','，呃，','，'))),o(stop[:-1]),c(pause),n(stop)]
        elif category=='connective':
            base=q(('大专','高中','中专','本科','硕士','研究生','初中','大学','高中毕业','博士','小组长','主管','科长','班长','主管级','大专学历','三年','两年','五年','一年','半年'))
            part=q(('以上','以下','以内'))
            parts=[k(who+q(('要求','至少是','需要','这边要求','基本上都是','最少是'))),o(base+q(('跟','和','及','或者'))+part),c(pause),n(base+q(('及','或'))+part),k('的'+q(('才行','就可以','人员','学历','这样的一个条件','都可以','一个要求')))]
        elif category=='plural':
            first=who+q(('一','一个','一组','这','这个','三','那','那边','先'))
            again=who+q(('这边','都是','每次','每个','其实','一组','这一组','这边这组','每组','到时候'))
            count=q(NUMBERS)+q(('个','名','家','条','件','位'))
            parts=[o(first),c(q(('，','呃','','，呃','啊','啊，'))),n(again+extra+pred+count+people)]
        elif category=='predicate':
            start=q(('这','那','你们那边','我们这里','那边','现在','咱们','我们'))
            ending=q(('想一下','拿一下','看一下','讨论一下','聊一下','定一下','说一下','定好','放好','拿过来','安排好'))
            action=q(('需要','也要','也得','可能得','肯定得','你觉得','我觉得','应该','可以','他会'))
            parts=[k(start),o(action),c(q(('','','，呃，','，','呃'))),n(action+ending),k(noun)]
        elif category=='stem':
            start=q(('我说的是','你要的是','咱们打算','我这里是','我们部门是','你们是','你要不要','就是','其实就是','还有那个'))
            actor=q(('大家','同学','客户','顾客','志愿者','负责人','工作人员','咱们几个','家长','大伙儿','另外那个同事'))
            parts=[k(start),o(actor[0]),c(pause),n(actor+q(('组织的','做的','准备的','报名的','办的','参加的','拿过来的','自己做的','负责的','他们自己设计的')))]
        elif category=='count':
            a,b=two(NUMBERS[:9])
            unit=q(('个','名','台','条','部','份','位','间','本','张'))
            parts=[k(who+extra+q(('拿','带','找','用','招','招聘','订','准备','安排','推荐','选','选出','布置'))),o(a+unit),c(pause),n(b+unit+q((people,noun)))]
        else:raise ValueError(category)
        return self.compose(parts,mode)

    def keep(self,category):
        q=self.single
        v,name,who,people,pause=self.ingredients()
        x,y=self.r.sample(self.teams,2)
        left=who+v+name
        right=who+q(('出发的时候','去的时候','那天','回来的时候','明天','上班的时候','平时','等会儿','下次'))+v+name
        talk=v+name[0]+pause+v+name
        if category=='report':
            line=q(('他们说的是','刚才他说','你听她说','录音里面是','那个人说','他当时说','我们大家说的是'))+q((left,talk))+pause+q(('但是我说','我说','其实他是在说','另外那个人说','你说的却是','老师说的是'))+right
        elif category=='repeat':
            line=q(('先说','反复说','再说一遍','大家跟我念','我说两遍','应该重复','请重复','记住这个'))+q((talk,left+pause+left,x+pause+x+'的情况',name[0]+pause+name))
        elif category=='list':
            line=q(('关于','分开讨论','现在看看','咱们的','包括','还有','先听'))+x+'方面'+pause+y+'方面'+q(('都有问题','也很重要','还要考虑','和技术方面','两个方面都要','分别说一下'))
        elif category=='question':
            line=left+q(('吗，还是','了没有，','对吧？那么','啊？那','，是不是','行吗？','么，'))+right+'吗'
        elif category=='parallel':
            line=q(('第一个是','先看','先说','一个是','前面是','去年是'))+left+pause+q(('另一个是','第二个是','后来是','我这次是','今年是','还有一个是'))+right
        elif category=='conditional':
            line=q(('如果','要是','假如','只要','可能','万一','我不确定'))+left+pause+q(('不然','否则','还有可能','那么','还得看','要是'))+right
        elif category=='exact':
            line=q(('保留我的改口','请记下所有说法','按原话记录','一字不改','准确地复述','照我说的录下来','都要原封不动'))+'，'+q((talk,left+pause+right,x+'方面'+pause+y+'方面',x+'，不对，'+y))
        elif category=='literal':
            line=left+pause+right+q(('，这是我听到的原文','，这是我的原话','，这是歌词','，你不要改','，我说的两遍都保留','，不需要整理','，就写这几个字','，这两件事要分开记'))
        elif category=='emphasis':
            line=q(('很重要','我再说一次','我就是要强调','真的','真的真的','一点也不','反正','一直'))+q((v+v+name,people+pause+people+'的情况',left+pause+left,who+'自己'+pause+who+'自己的意见'))
        elif category=='permission':
            line=q(('他要我','老师让他','刚才是让他','他说我能','你能不能','你问我是不是','为什么不让大家'))+v+name+pause+q(('他说可以','可以就','不可以','不能这样','但我没同意','没有人说','我可没答应'))+v+name
        elif category=='history':
            line=who+q(('平时','之前','原来','过去','以前','最早','先','上次','刚才','每次','本来','曾经'))+v+name+pause+q(('现在','但这次','再','这次','另外一次','后来','将来','也要','可能又得'))+right
        elif category=='neutral':
            line=q(self.begin)+q(TOUCH)+q(self.end)+q(TOUCH)+q(self.back)
        elif category=='similar':
            p=q(('工作','学习','通知','同学','句子','房间','路线','时间','方式','方向','成绩','老师','员工','薪资','预算','计划','费用','积分','物资'))
            line=q(('这个','它这个','咱们的','我这个','用','准备','他们这个'))+p+pause+p+q(('的安排','很难说','方面也要考虑','相对少','都得考虑','的内容是','要跟实际对应','现在比较忙','到底什么情况','我来负责'))
        elif category=='multiple':
            unit=q(('个','组','批','件','台','名','人','位'))
            u=q(NUMBERS)+unit
            line=q(('每组','每个小组','一个班','每人','每个部门','我们这边','上午','星期一','早上'))+u+q(('，','，然后','呃，','，嗯，'))+q(('两个小组','第二组','另一个班','另外一边','那边','下午','下周','还有'))+q(NUMBERS)+unit+people
        elif category=='alternatives':
            a,b=self.r.sample(NUMBERS,2)
            unit=q(('个','张','件','次','台','条','组','名'))
            line=who+q(('可以选','要不要','是买','想要','觉得','又有','会用','考虑'))+a+unit+pause+q(('或者','还是','要不','甚至','甚至是','还是说','包括','还是应该','也可以选'))+b+unit+people
        elif category=='quote':
            line=q(('怎么写','写作','拼写是','原文里面是','我讲的是','我们说的就是','读的是'))+'“'+q((talk,left+pause+right,x+'，不是，'+y))+'”'
        elif category=='negation':
            line=who+q(('不是说','不能说','没有说','不是不让你','其实不太想','不是不','谁说我不会','他没说要'))+v+name+pause+q(('但','也不是','更不能说','并不是','我们并没有','也没有人说','倒不是','都没人提过'))+right
        elif category=='time':
            a,b=self.r.sample(('昨天','上次','今天','那天','上午','下午','早上','晚上','第一天','明天','昨天上午'),2)
            line=who+a+q(('','啊','的时候'))+q(('，','和','呃，','，嗯，','，还有','跟','，包括'))+b+q(('也','也要','也得','都得','都','还会','还要','又要','继续','还得','总会'))+v+name
        elif category=='natural':
            count=q(NUMBERS[:6])
            unit=q(('个','批','件','张','套','组','家','条','位'))
            line=who+'这边'+q(('现在','他们','需要','只有','暂时需要','一共','先来'))+count+unit+people+pause+count+unit+people+q(('里面有','的要求是','才行','的话就','我觉得有点少','还是够的','你看行不行'))
        elif category=='conversation':
            line=who+q(('知道','明白','看一下','想一下','研究一下','考虑一下','记一下','了解一下'))+x+pause+q(('我觉得','这个方面就是说','反过来讲','再比如说','然后呢','比方说','另外就是','你也要注意','差不多就是'))+y+'的情况'
        else:raise ValueError(category)
        return self.compose([k(line)],SAME)


def generate(w,dest):
    rng=random.Random(SEED)
    base=w/'editsDialog'
    assert digest(base/'examples.json')==SOURCES[base.name]
    replay=load(base/'examples.json')
    earlier=load(base/'registry.json')
    stats={};registry={};examples={}
    for name,retained,total in [('valid',4400,10900),('train',86000,173000)]:
        bank=examples[name]=[]
        group=stats[name]=Counter()
        valid=name=='valid'
        supplied=Flow(rng,valid)
        other='train'if valid else 'valid'
        used=set(earlier[other])|set(registry.get(other,[]))
        seen=set();both=set()
        def accept(mode,text,labels,family):
            if not 10<=len(text)<=94 or len(text)!=len(labels):return
            out=render(text,labels) if mode!=SAME else text
            if not out or len(out)<5 or (mode!=SAME and h(out)==h(text)):return
            u,v=h(text),h(out)
            if u in used or v in used or u in seen:return
            seen.add(u)
            both.update((u,v))
            group[family]+=1
            bank.append([text,mode,labels])
        for text,mode,labels in rng.sample(replay[name],len(replay[name])):
            accept(mode,text,labels,'replay-'+str(mode))
            if len(bank)==retained:break
        assert len(bank)==retained
        for attempt in range(3*total):
            if len(bank)==total:break
            if rng.random()<.555:
                kind=rng.choice(MATCHES)
                tag,txt,loc=supplied.restart(kind)
                if tag!=SAME and len(set(txt))<8:continue
                accept(tag,txt,loc,'amend-'+kind)
            else:
                kind=rng.choice(CONTROLS)
                accept(*supplied.keep(kind),'keep-'+kind)
        assert len(bank)==total
        registry[name]=sorted(both)
        rng.shuffle(bank)
        print(name,len(bank),group,flush=True)
    assert set(registry['train']).isdisjoint(registry['valid'])
    dest.mkdir(exist_ok=False)
    save(dest/'examples.json',examples)
    save(dest/'registry.json',registry)
    doc=dict(seed=SEED,base=SOURCES,counts=stats,sizes={k:len(v)for k,v in examples.items()},
             sha=digest(dest/'examples.json'),registry=digest(dest/'registry.json'),
             sourceCode={p.name:digest(p)for p in (Path(__file__),Path(__file__).with_name('mix.py'))})
    save(dest/'manifest.json',doc)
    print(doc['sha'],doc['registry'],flush=True)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Assertions required')
    generate(*map(Path,sys.argv[1:3]))
