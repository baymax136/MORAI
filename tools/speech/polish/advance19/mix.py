"""Generate false starts and withdrawals without reading any evaluation text.

Sampling is independent of the diagnostic answers. The first fold replays
the original dialogue training split. The other examples pair a repair
with scope, uncertainty, indirect speech and ordinary-list counterexamples.
The same dimensions, positional features and eleven labels are retained.
"""
import sys
import random
import re
from pathlib import Path
from collections import Counter
from field19 import h,digest,load,save,fingerprint
from turnpairs19 import plain as k,old as o,cue as c,new as n,carry
from turnspan19 import SAME,DIRECT,REPEAT,MULTIPLE,IMPLICIT,annotate,render,KEEP

SEED=19832024
SOURCES={'editsDialog':'5684615c3101b8efa906977fe1ed35d0ccc685881b96c6c845c765a7f33603d7'}
FRONT='我这边是这样 目前呢 我想了一下啊 这个地方我记得 你等我说完 就是说 刚才也提过 你看哈 具体来说 还有一件事儿 大概就是 嗯对对对 我倒觉得 我来讲一下 我跟你讲 咱这大概啊 先看这个 之前开会的时候啊 在这件事上 那这个方面呢 从目前来看 我看不如 跟你商量个事情 另外就是 好吧 那个那个 那反正呢 现在的问题是 那这样吧 呃然后 我说的意思呢'.split()
BACK='这个我也不太懂 大家觉得怎么样 这样可能会稳妥一些 我也没去过 大概是这个意思 后头还得再沟通 都来得及 不过也只能这样 我看这样可以 你们看行不行 这只是我个人的建议 后面具体再聊 这才比较合适 大概是这样子吧 主要还是方便 怎么样呢 我想的就是这么个事情 就是怕时间太紧 这个你自己看吧 好像也说得通 你看是不是这样 是不是这么个意思 然后我们就接着讲 嗯你接着说 这个是我之前提的那个 还没有通知他们呢 你觉得呢'.split()
SURNAMES='孙赵蒋田郑谭邢曹郝杨何黄祝许金谢邓唐曾季叶邵侯温邱高陈沈宋严李吴程俞周项陶胡朱严熊孔冯辛罗段余葛穆韩龚于卫常雷窦孟赵马蔡张毛萧'
EQUIP='木工工具包 照明装置 音频接口 模型支架 刀具架 防滑踏板 呼叫器 风扇底座 纸巾架 训练手套 展板支架 水平仪 遮光罩 提词板 记分板 读卡设备 打印耗材 报名简章 邀请函 值班名单 用餐安排 出行须知 出场顺序 小组分工 计算过程 训练样品 排班说明 作品说明 舞台布置 分组名单 座位分布 进场流程 宣传物料 培训教材 表演服装 讲解视频 调查问卷 读书笔记 作品照片 交流提纲 练习曲目 施工方案 采访稿件 演员名单 大会资料 课程大纲 复习资料 演示文档 交通示意图 反馈记录 会议章程 产品目录 团队介绍 活动流程表 安装手册 挂号凭证 平面图纸 操作步骤 问题清单 书籍目录 反馈报告'.split()
VERB='准备 排查 处理 查看 解决 说明 介绍 商量 商讨 确认 协调 研究 讨论 复核 统计 发放 接收 登记 转交 布置 收集 整理 设计 核对 检查 试验 带上 寻找 选用 展示 修改 拷贝 导出 完成 看看 了解 打印 存好 送来 拿来 选出 汇总 翻看 发出 布置 取出 提供 总结 找找'.split()
PLACES='接待室 机房 南侧 通道边 商店 咖啡屋 排练室 停车区 二号馆 进出口 西北角 河边 路口 茶馆 大厅 小广场 报告厅 大剧院 观众席 休息室 码头 服务台 站台 篮球馆 小剧场 餐厅 宿舍门口 小区前门 运动场 火车站 影厅 多功能厅 办公区 露营地 开发区 走廊 学校后门 大桥边 展台 车站 会展中心 图书室 地铁口 侧门 音乐厅 实验室 东侧 新校区'.split()
COLS='黑 灰 白 银 红 米黄 酒红 咖啡 深蓝 墨绿 浅灰 蓝 青 紫 橘 浅黄 浅棕 淡绿 天蓝 玫红 桃红 藏青 深灰 橙 深紫 暗红 金 米白 青灰 浅蓝'.split()
TOPICS='方式 问题 情况 原因 想法 工作 企业 产品 时间 主题 方向 人员 预算 活动 岗位 地点 数量 品种 设备 日期 材料 安排 教学 道路 手机 环节 饮食 管理 费用 销售 位置 品质 作用 进度 面积 规模 全勤 项目 机会 规则 处理 价格 名称 路线 负担'.split()
NUMBERS='一 两 三 四 五 六 七 八 九 十 十一 十二 十五 十八 二十 三十 四十 六十 八十 一百'.split()
CUES=('不对','哎不对','错了','记错了','不','哦不','不是','啊不是','哦不是','哎不','不不不','我说错了','我刚说错了','说错了','我记错了','搞错了','我说反了','口误','不对不对','那个不对','嗯不对')
INTERRUPT=('，','，','，','，','。','','','，嗯，','，呃，','呃','啊','，那个，','，啊','呃，','，就是','就是','，这个，','，那个','，我是说，','，哦，','，嗯','呃就是','，然后，')
REASONS=('太挤了','已经关门了','装修还没结束','有点远','好像不开放','可能去不了','出了点问题','赶不及','人实在太多','太小了','外面还在下雨','我想起来还有事','那个不太合适','突然有点事','大家都不太方便','现在时间不够','太麻烦了','可能赶不上','中间有点事','那天有活动','天气不太好','大家都去过了','师傅不在','怕弄丢了','地方太偏了','临时有变','进不去','要排很久的队','不太舒服','我看有点困难','差点忘了还要去接人','他应该还没回来')
UNIT='只 本 份 盒 箱 桶 杯 张 名 盘 人 包 组 套 个 盏 块 条 双 班 台 间 批 支 位 节 站 公里 小时 层 次 瓶 分钟 辆'.split()


class Mix:
    def __init__(self,randomizer,valid):
        self.r=randomizer
        self.single=self.r.choice
        self.head=EQUIP[-13:] if valid else EQUIP[:-13]
        self.verb=VERB[-9:] if valid else VERB[:-9]
        self.where=PLACES[-10:] if valid else PLACES[:-10]
        self.surname=SURNAMES[-12:] if valid else SURNAMES[:-12]
        self.shade=COLS[-6:] if valid else COLS[:-6]
        self.reason=REASONS[-8:] if valid else REASONS[:-8]
        self.topic=TOPICS[-10:] if valid else TOPICS[:-10]
        self.front=FRONT[-6:] if valid else FRONT[:-6]
        self.back=BACK[-6:] if valid else BACK[:-6]

    def chance(self,p=.5):
        return self.r.random()<p

    def names(self):
        surname=self.r.sample(sorted(set(self.surname)),3)
        form=self.single(('小{}','老{}','{}老师','{}经理','{}工','{}师傅','{}姐','{}哥','{}主任'))
        return [form.format(x)for x in surname]

    def frame(self,parts,long=False):
        q=self.single
        lp=q(self.front)+q(['','，','，','，','，','。']) if self.chance(.68 if long else .33) else ''
        rp=q(['，','。','，','，','，','然后'])+q(self.back) if self.chance(.68 if long else .43)else ''
        if long and self.chance(.48):
            lp=q(['还有还有','其实呢这个事情','刚开的这个会','嗯我还是觉得','好吧要不这样','对啊我说的这个','我其实也是觉得','这样吧','呃','我看这个应该是这样的','我们公司这块'])+'，'+lp
        final=q(['。','。','。','？','！','','。','。','，对吧？','，然后。','，嗯。'])
        return annotate([k(lp),*parts,k(rp+final)])

    def cue(self):
        return self.single(('，','，','，','，','。','。','啊，','吧，',''))+self.single(CUES)+self.single(('，','，','，','','，','，','。'))

    def repair(self,case):
        q=self.single; s=self.r.sample
        personal=q(['你','我们','同学们','他','我','大家','咱们','这些人','他们','你们','她'])
        verb=q(self.verb);noun=q(self.head)
        old,new,last=self.names()
        first,second,third=s(self.where,3)
        a,b,d=s(NUMBERS,3)
        obj=q(self.head)
        what,topic,other=s(self.topic,3)
        mode=IMPLICIT
        br=q(INTERRUPT)
        subject=q(['我','他','你','大家','同学','我们','你们','咱们','同事','他们','公司'])
        if case=='unfinished':
            stem=q(['把','我想'+verb,'我说的是','他们负责','还有那个','比如说','就是说','让他来'+verb,'想申请一下','咱们的','刚才提过的','我觉得','还缺点儿','要带上','叫他们先'+verb])
            fragment=noun[:self.r.randrange(1,len(noun))]
            if self.chance(.44):
                old0=stem+fragment
                pieces=[o(old0),c(br),n(stem+noun)]
            else:
                pieces=[k(stem),o(fragment),c(br),n(noun)]
            end=q(['能不能再'+verb+'一下','一定要先弄好','我放在'+first+'了','怎么办','这个方面还有点问题','谁收着呢','先留一份','的时候还没准备好','就是那边提出来的嘛','是'+old+'准备的吗','还没决定放哪','也拍张照片','都带走了吗'])
            pieces.append(k(q(['','，','，'])+end))
        elif case=='reroute':
            action=q(['去','到','就在','放在','约在','开到','先去','坐','准备','拿','带','借','要','用','选'])
            tail=first if action.endswith(('去','到','在')) else noun
            start=personal+q(['','就','也','准备','一般','主要','还是'])
            stem=action+tail
            extra=q(['出发的时候','到时候','下去之后','今天上午','那个时候','每次','晚一点','下班以后','刚才说','如果需要就'])
            pieces=[o(start+stem[:len(action)+1]),c(q(['，呃，','嗯，','，','啊就是','，然后，','，噢，'])),n(start+extra+stem),k(q(['嘛','，看情况','，先说好','，你看看','，然后','，行不行','之后呢','吧']))]
        elif case=='retrace':
            old0=q(['我们要'+verb,'当时不清楚怎么'+verb,'需要他去'+verb,'我说的是'+noun,'还要注意'+noun,'大概还要'+verb,'得想办法去'+verb])
            again=q(['这个','那个','关于那个','关于这个','其中那个','咱们自己那个'])
            pieces=[o(old0+again+noun[:1]),c(br),n(old0+again+noun)]
        elif case=='resume':
            starter=q(['把'+noun,'在'+first,'还有我们','我说的','给'+new,'我们这边','前面提过','这个活动','我们团队','就是说他','我身边的人','公司里面','他们','当时我们'])
            wrong=q(['给','这个','也','我','今天','先','那个','想','在那','是','你就','还','大概得'])
            pieces=[o(starter+wrong),c(br),n(starter+q(['是要','要不要','得','还得请人','能不能','要去','首先要'])+verb),k(q(['一下','这个问题','这个事情','嘛','他那边的事情','我刚才提的'+noun]))]
        elif case=='name':
            same=q(['负责','说','提了','准备','需要','得','带大家去','去','刚才在','主要在','愿意去','过去'])
            who=q([old,'他','我们','我','他们'])
            name=q([new,'你','咱们',last])
            pieces=[o(who+same),c(q(['，呃，','，那个，','啊，','，不是，','，嗯不是，','哎不是','，应该是'])),n(name+same),k(verb+noun)]
        elif case=='topic':
            start=q(['那','关于','不过','还有','然后就是','所以说','就','那么','对','就是'])
            cl=q(['这个','咱们的','咱们这个','那个','一个是','这个','他的','你们的','这个公司的'])
            tail=q(['的话','这方面','这里','的问题','这一块','这边','这个事情','上面','这个方面','的问题呢'])
            pieces=[k(start),o(cl+what+tail),c(q(['，嗯，','，呃，','啊呃','，哎，','，呃，呃，','，哦不对，'])),n(cl+topic+tail),k(q(['我们就先这样','怎么安排','是不是要再看一下','就说到这里','有什么要求','才是重点','就是我觉得','那就这么定了','还要看看','要再讨论一下']))]
        elif case=='range':
            unit=q(UNIT)
            m=q(['三','四','五','七','八','十一','十二','二十','十'])
            u=q(['到','至']);after=q(['六','九','十五','二十','二十五','四十','五十','七十','九十','一百'])
            pre=q(['大概需要','最多','大致有','准备了','一共有','我估计是','差不多是','这次可能有','有','一般就是'])
            suffix=q(['左右','吧','差不多','这样子','之内','就行','比较好','上下'])
            choices=[(m+unit+suffix,m+u+after+unit+suffix),(m+u,m+unit+suffix),(m+u+a+unit,m+u+b+unit)]
            xx,yy=q(choices)
            pieces=[k(pre),o(xx),c(q(['，','，呃，','，嗯','，','，啊，','，那个，','，呃就是，'])),n(yy)]
        elif case=='meaning':
            start=q(['这个','我们的','刚才提到的','这个活动的','他们公司','大家','最后','商品的','主要是'])
            same=q(['有点','不太','不是那么','并不是','也就','真的','确实','还是','还有点','有可能','可能'])
            first0,second0=s(['好','合适','方便','合理','简单','紧张','具体','稳定','准确','专业','清楚','熟悉','负责','理想','满意','及时','必要','困难','明显','麻烦','可靠','划算'],2)
            pieces=[k(start),o(same+first0),c(q(['，','，呃，','，应该说，','，啊，不是，','，哎，'])),n(same+second0)]
        elif case=='actions':
            verb1,verb2=s(self.verb,2)
            lead=q(['可能得','记得','我觉得要','还需要','要','其实要','也可以','肯定是','首先要','还是要','这次会','可以'])
            tail=q(['这些','这批','给大家的','一些','整体的','我们的','这份','一下这个'])+noun
            pieces=[k(subject),o(lead+verb1),c(q(['，呃，','，不，','，我指的是，','，哦，','，应该说，','，不是，'])),n(lead+verb2),k(tail)]
        elif case=='literal':
            who=q(['我们','这几天','我有个朋友','公司的','我家','今天','他那边'])
            action=q(['在','去','有','买','决定','下个月','这个','当时','需要','一直都','打算'])
            pieces=[o(who+action),c(br),n(who+action+q(['一起','考虑','在那边','帮忙','来','专门去','过去','想办法去'])+verb+noun)]
        elif case in ('reason','swap','replacement','retainSubject'):
            mode=DIRECT
            cue=q(['，算了，','。哎，','，不行，','。等等，','，等一下，','。不对，','，哎，算了，',self.cue()])
            reason=q([q(self.reason),first+q(self.reason),q(['明天','今天','现在','那边','这边','最近'])+q(self.reason)])
            choice=q(['就','还是','那就','不如','改成','改为','要不','干脆'])
            frame=q(['去','到','定在','住在','集合在','停在','约在','先去','先到'])
            if case=='reason':
                orig=q(['先','我','那就','你','我们','咱','最好','大家',''])+frame+first+q(['','吧','好了','就行'])
                pieces=[o(orig),c(cue),k(reason+'，'),n(choice+frame+second+q(['','吧','好了','得了']))]
            elif case=='swap':
                orig=q(['我们','这次','今天','咱们','他们','我们决定','准备','我想',''])+q(['骑车','一起去','搭大巴车','自己做','拿过去','找人修','要大的','买一个','分头弄','买两个','坐高铁','叫人来取'])
                final=q(['换个时间','叫辆车','直接走过去','等下次吧','重新安排一下','先放一放','坐飞机','换个方式','一起去吧','等他们过来','用旧的','借一套吧','再去一趟'])
                pieces=[o(orig),c(cue),k(reason+'，'),n(choice+final)]
            elif case=='retainSubject':
                pieces=[k(q(['我','他','我们','咱们','大家','我这边','他们','回头我们'])+frame),o(first),c(cue),n(second),k(q(['见面','集合','休息','先看看','问问','等着','找她','领号','去一趟','办事情']))]
            else:
                action=q(['跟','问','找','喊','让','请','通知','叫'])
                tail=q(['来','过来','过去','去','看看','去办','说一声','负责','来一下','做一下'])
                why=old+q(['没空','不在','还没来','还没回来','有活动','在上课','那天不行','临时请假','出门了','休息','不方便','还在忙','有事','要出差'])
                pieces=[o(action+old+tail),c(cue),k(why+'，'),n(action+new+tail)]
        elif case=='self':
            mode=REPEAT
            old0=q([what+'的情况',first+'的',old+'去的','咱们的'+obj,'年龄大的',a+'个人的','上面那种',verb+'的','A组的'])
            fresh=q([topic+'的情况',second+'的',new+'去的','新的'+obj,'年纪小的',b+'个人的','下面那种',q(self.verb)+'的','B组的'])
            pieces=[k(q(['我说的是','按照','具体说说','我提到的','那个','看看','反正就是','那就','我们考虑'])),o(old0),c(q(['，不是说','，不是','，说的不是','，我指的不是','，不是那个'])),o(old0),c(q(['，就说','，我说的是','，是','，我是说','，说的是'])),n(fresh)]
        elif case=='multiply':
            mode=MULTIPLE
            unit=q(UNIT);act=q(['找','让','叫','安排','请','通知'])
            form=q(['去','在','约在','定在','放在'])
            colors=s(self.shade,3)
            A,B,C,prefix,post=q([(a+unit,b+unit,d+unit,'大概需要',''),
                        (first,second,third,subject+form,''),
                        (old,new,last,act,'负责'+verb+noun),
                        (*(col+'色' for col in colors),q(['咱们订','我选','买','给我来','换']),'的'+noun)])
            middle=q(['，再想一想，','，最后','，最后还是','，我确定了，','。等一下，','。哦，还是','，等等，','。我确认过了，','，刚刚看了下，','，那就','，最后是','，最终就','，哎还是','，问了下，是','，哎，只要',self.cue()])
            pieces=[k(prefix),o(A),c(self.cue()),o(B),c(middle),n(C),k(post)]
        elif case=='modifier':
            mode=DIRECT
            x,y=s(self.shade,2)
            start=q(['我们只要','你想看看','我准备挑','那就拿','你去找','麻烦给我来','请给大家准备','我们考虑','去看一下','咱们试一下','他们用','先买'])
            left,right=q([(x+'色的',y+'色的'),(old+'的',new+'的'),('便宜的','贵点的'),(first+'的',second+'的'),('小号的','大号的'),('上午的','下午的'),('周三的','下周的'),('进口的','国产的'),('外面的','里面的'),('短的','长的')])
            pieces=[k(start),o(left),carry(noun),c(self.cue()+q(['','是','要','是要','我说的是','换成','要的是','选'])),n(right),k(q(['','就行','这个','就好','比较好','吧']))]
        else:
            raise ValueError(case)
        return mode,*self.frame(pieces,case not in ('multiply','reason','swap','modifier') and self.chance(.76))

    def contrast(self,case):
        q=self.single; s=self.r.sample
        who,other,_=self.names()
        x,y=s(self.where,2)
        verb=q(self.verb); noun,obj=s(self.head,2)
        a,b=s(NUMBERS,2);unit=q(UNIT)
        qty1,qty2=a+unit,b+unit
        adj,nxt=s(self.shade,2)
        t0,t1=s(self.topic,2)
        flag=q(['我看','我们讨论的','刚才说的','我感觉','他讲的','你看','现在','当时提过的','还有'])
        if case=='parallel':
            t=q([who+verb+noun+'，'+other+verb+obj,
                 '上午在'+x+'，下午在'+y+'，两边我们都得去',
                 '先谈这个'+t0+'的问题，再说这个'+t1+'的问题',
                 '我在'+x+'，他在'+y+'，中间还隔着一条路',
                 '不是'+noun+'的问题，是'+obj+'的问题',
                 '说到'+t0+'的话，还有这个'+t1+'的话，也都得考虑进去',
                 '具体'+t0+'方面，'+t1+'方面，今天都讨论一下',
                 noun+'要'+adj+'色的，'+obj+'要'+nxt+'色的',
                 '如果不去'+x+'那咱们就去'+y+'吧',
                 '你帮我'+verb+noun+'，我帮你'+verb+obj])
        elif case=='number':
            t=q(['有的可能'+qty1+'，有的可能'+qty2,
                 '最多'+qty1+'，超过'+qty2+'就要另外算了',
                 '这边一共是'+qty1+'，其中有'+qty2+'要带走',
                 '他们'+qty1+'，我们'+qty2+'，分开算',
                 '差不多'+qty1+'，'+qty2+'吧，我也搞不清',
                 '那么'+qty1+'的话和'+qty2+'的话差距多大',
                 '这'+a+unit+'，'+b+unit+'，这都是两个不同的档次',
                 '以前是'+qty1+'，我还记得，后来就是'+qty2,
                 '他要是带'+qty1+'过来就按'+qty1+'算，不要说成'+qty2,
                 '咱们到底用'+qty1+'，还是'+qty2+'？',
                 '比如说'+qty1+'，呃，有时候可能是'+qty2+'也不一定'])
        elif case=='literal':
            t=q(['他刚才原话是','老师说过','你说的那句是','我照着念一下','她是这么说的','标点也都保留','不要删这句话里的任何一个字','这是逐字记录','原来写的是','只是练习一下','帮我转述一下','应该原封不动写下来'])+q(['，','：',''])+q([who+'要去'+x+self.cue()+other+'去'+y,qty1+self.cue()+qty2,'我要'+adj+'色的，不对，改成'+nxt+'色的',noun[:1]+'，'+noun+q(self.back)])
        elif case=='compete':
            t=q(['我提议去'+x+'，'+who+'觉得不对，'+other+'提议去'+y,
                 '这两个都不是，'+x+'也不行，'+y+'也不行',
                 '一个说要去'+x+'，一个说要去'+y+'，还没定',
                 '不是说不能去'+x+'，是'+y+'方便一点',
                 '这张图上的'+x+'不对，'+y+'也不对',
                 '你让我去'+x+'，不是我让你去'+x,
                 '原来在'+x+'，我记得，后来搬到了'+y,
                 '别以为'+noun+'做得不对就是'+who+'的问题',
                 '你觉得'+t0+'不对，怎么不想想'+t1+'呢',
                 '不是说'+who+'没时间，他只是要先去'+y])
        elif case=='repeat':
            t=q([noun+'，'+noun+'，重要的事说两遍',noun+'是'+noun+'，'+obj+'是'+obj,
                 '这个'+t0+'啊，'+t0+'还是得大家一起想办法',
                 '你'+verb+'我，我'+verb+'你，都是一样的嘛',
                 '你先看看'+noun+'，'+noun+'里面应该有写',
                 '把'+noun+'给'+who+'，'+who+'会'+verb+'的',
                 '我们一起去'+x+'，'+x+'那个地方去过的人很多',
                 '我觉得你觉得自己对其实很正常',
                 '你问我我觉得'+obj+'怎么样是不是',
                 '他一说'+verb+'我就想起上次'+verb+noun+'的时候',
                 '你说的那个人，我们还有一个'+who+'也是这个姓',
                 '先说说咱们的'+noun+'，比如说'+noun[:2]+'方面的问题'])
        elif case=='listed':
            t=q([x+'，'+y+'，还有'+q(self.where)+'这几个地点都得看',
                 '呃'+t0+'的话，嗯，'+t1+'的话，我们就分开讨论',
                 '像'+adj+'色的，呃，'+nxt+'色的这种，都有可能',
                 '第一呢就是'+t0+'，第二呢就是'+t1+'，两个都很关键',
                 '你们的'+t0+'和他们的'+t0+'到底有什么不同',
                 '他们每个人都要'+verb+'，不是说'+who+'去'+verb+'就够了',
                 '这一批是'+qty1+'，嗯，'+qty2+'是上一批的',
                 '我想问一下'+who+'，还有'+other+'的意见'])
        else:raise ValueError(case)
        t,_=self.frame([k(flag if self.chance(.4) else ''),k(t)],self.chance(.52))
        return SAME,t,[KEEP]*len(t)


ACTIVE=('unfinished unfinished reroute reroute retrace resume name topic topic range range meaning actions literal reason reason swap replacement retainSubject self multiply multiply modifier modifier').split()
NEGATIVE='parallel number literal compete repeat listed'.split()


def generate(w,dest):
    rng=random.Random(SEED)
    assert all(digest(w/name/'examples.json')==sha for name,sha in SOURCES.items())
    earlier=load(w/'editsDialog'/'examples.json')
    prior=load(w/'editsDialog'/'registry.json')
    generated={}
    index={}
    stats={}
    for split,total,replay in [('valid',7700,3500),('train',117000,53500)]:
        rows=generated[split]=[]
        hashes=set()
        inputs=set()
        count=stats[split]=Counter()
        subset=earlier[split]
        rng.shuffle(subset)
        other='train' if split=='valid' else 'valid'
        forbidden=set(prior[other])|set(index.get(other,[]))
        supplier=Mix(rng,split=='valid')

        def accept(x,tag,at,group):
            if not 9<=len(x)<=94 or len(x)!=len(at):return
            y=x if tag==SAME else render(x,at)
            if not y or len(y)<5 or (tag!=SAME and h(y)==h(x)):return
            if re.search(r'[，。]{2}|的的|在在|你们们|我们们|到到|是是|给给|要要|就就|去去',x+y) and not group.startswith('old'):return
            a,b=h(x),h(y)
            if a in inputs or a in forbidden or b in forbidden:return
            inputs.add(a)
            hashes.update([a,b])
            count[group]+=1
            rows.append([x,tag,at])

        for x,tag,at in subset:
            accept(x,tag,at,'old-'+str(tag))
            if len(rows)==replay:break
        assert len(rows)==replay
        attempts=0
        while len(rows)<total:
            positive=rng.random()<.554
            case=rng.choice(ACTIVE if positive else NEGATIVE)
            tag,x,at=(supplier.repair if positive else supplier.contrast)(case)
            accept(x,tag,at,('edit-' if positive else 'same-')+case)
            attempts+=1
            if attempts>total*4:raise ValueError('Exceeded sample budget')
        rng.shuffle(rows)
        index[split]=sorted(hashes)
        print(split,len(rows),len(hashes),count,flush=True)
    assert not set(index['train']).intersection(index['valid'])
    dest.mkdir(exist_ok=False)
    save(dest/'examples.json',generated)
    save(dest/'registry.json',index)
    doc=dict(seed=SEED,base=SOURCES,counts=stats,sizes={k:len(v)for k,v in generated.items()},
             sha=digest(dest/'examples.json'),registry=digest(dest/'registry.json'),
             sourceCode={Path(__file__).name:digest(Path(__file__))})
    save(dest/'manifest.json',doc)
    print(doc['sha'],doc['registry'],flush=True)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Assertions required')
    generate(*map(Path,sys.argv[1:3]))
