"""Synthetic disfluencies in train-only spontaneous backgrounds.

Create supervised edit scripts, not free paraphrases. Remove a superseded
value only when its replacement is explicit or a short local restart with
the same frame. Generate paired traps with competing speakers, tense,
quotation, unresolved questions, comparisons and withdrawals of a change.
No benchmark transcript, score or 4B output supplies a training example.
"""
from pathlib import Path
from collections import Counter,defaultdict
import argparse,random,re
from field19 import data,digest,save,load,fingerprint,h,letters
from pathdata19 import material
from dataset19 import lexicon
from turnspan19 import (KEEP,OUT,CUE,NEW,REASON,TRAIL,SAME,DIRECT,MULTIPLE,
                        REPEAT,IMPLICIT,annotate,render)

SEED=192023
NUM='一 两 三 四 五 六 七 八 九 十 十一 十二 十四 十五 十六 十八 二十 二十四 三十 三十五 四十 五十 六十 七十 八十 九十 一百 一百多 两百 三百 四百 五百'.split()
TIME='清晨 傍晚 明天 后天 今天 下午 晚上 早上 周二 周三 周四 周五 周六 周末 星期二 星期六 下周三 下周末 明晚 明早 下个月 上个月 五月 六月 暑假 寒假 年底 下半年 下半年这个时候 月底'.split()
SIDE='左侧 背面 前台 门外 右侧 正面 侧面 入口那边 后排 楼上 楼下 过道里 窗户旁 大堂 东侧 西侧 中间 里面 北边 靠墙的位置 桌子下面'.split()
WAYS='开车 走路 骑共享单车 骑电瓶车 打车 坐高铁 换乘公交 坐飞机 搭同事的车 拼车 坐轮渡 乘地铁 自驾 包车'.split()
SHADES='浅蓝 淡黄 红 绿 藏青 橘黄 深蓝 灰 粉 蓝 米白 紫 纯白 棕 白 黑 灰白 银'.split()
OBJECTS='点心 水果 账本 帽衫 档案 雨衣 饮料 地图 电钻 铅笔 登记簿 蛋糕 书 筷子 文件夹 扇子 被子 鞋 灯泡 碗 围巾 花瓶 帆布包 面包 矿泉水 口罩 毛巾 书签 鼠标 杯子 练习册 礼物 靠垫 纸箱 资料袋'.split()
TITLES='编辑 店长 主任 经理 总监 会计 导演 护士 师傅 大爷 姐 阿姨 同志 哥 老师 前辈 师兄 工 老板 团长 队长'.split()
PEOPLE='唐 于 蒋 钟 邓 郭 高 洪 苗 颜 鲍 邵 苏 罗 周 董 李 文 何 范 傅 秦 梁 莫 祁 卢 钱 沈 陶 林 简 赵 陈 毛 鲁 吴 马 刘 孟 王'.split()
TEAM='产品部 开发部 业务部 市场部 销售一组 餐饮组 后勤部 运行部 采购部 维修组 设计部 总务处 接待组 保卫处 人事 财务 企划 统计组'.split()
LOC='展台 班车站 车站 地库 会议室 一楼 大会议厅 大门口 找人处 储藏室 资料室 三楼 北广场 天台 河边 门卫室 便利店 市民中心 快递站 书店 图书馆 后门 高铁站 电影院 报告厅 东区 主楼 礼堂 校门口'.split()
JOBS='开会 出发 交材料 值班 面谈 写作业 拍照 送到 参加活动 直播 讲解 抵达 开课 报名 排练 复查 准备 见面 交流 学习 值日 交接 取件 登记 入场 结束 送货'.split()
INFO='内容 目标 情况 设计 办法 规定 这种问题 进度 那个感受 条件 要求 方向 部分 证明 需求 流程 应用 效果 计划 好处 形式 观点 新闻 资料 政策 事情 话题 种类 功能 价格 概念 标准 道理 特点 模式 方案 方法 理由 能力'.split()
MODIFIER='现场 新版 紧急 高级 特殊 部分 书面 内部 线上 大型 电子 正式 实体 人工 初级 专业 业务 地区 工作 公司 年度 个人 临时 外部 当地 全国 小组 家庭 公共 核心 基础 具体 主要'.split()
HEADS='培训 交通 安全 卫生 设备 管理 基础 技术 消防 医疗 员工 学生 产品 系统 创业 教育 专家 运营 组织 电力 设计 商务 服务 电商 团队 开发 工程 文化 城市 研究 资料 知识'.split()
ENDING='小组 公司 团队 活动 项目 证明 课程 考核 办法 学校 中心 会议 计划 方案 标准 教师 人员 情况 设备 设计 培训 政策 流程 基地 协会 部门'.split()
SAY='我觉得 我记得 我看 我想了一下 咱们 我们 然后 那么 这样的话 如果方便的话 她当时跟我说 之前有朋友说 我们这儿 你看啊 我的意思就是 再就是 还有一个就是 总的来讲 我个人认为 其实 首先 我就想问下 那你能不能 就是说 这个的话吧'.split()
FILL='哦 啊 呃 嗯 额 哎 诶 欸 对 噢 唉 哎呀 嗯嗯 哦哦 那个 这个 就是 那个什么 怎么说呢 就是那个 然后'.split()
ERROR='我刚才说错了 说错了啊 我说错了 哎呀弄错了 我说反了 我记错了 我看错了 我刚看岔了 刚才嘴快了 一时口误 刚才是口误 说岔了 我数错了 我刚说的是错的 我讲错了 我讲反了 我搞混了 我记混了 等会我看看 等一下说反了 我纠正一下 我改一下 我想改一下 不是这个 我收回刚才那句 应该这么说 准确说 我这里更正一下'.split()
INTERRUPT='不 不是 不不 不是不是 不是不是啊 不对 不不不 不对不对 不应该是这个 不对啊 也不对 不对呀 也不太对 哦不 嗯不是 哎不对 那个不对'.split()
CHANGE='改成 改到 换成 改为 应该说是 直接换成 最后改成 还是 换一下改成 还是改成 确定是 最后选 就用 我是说 确定用 实际是 正确的是 我说的是 就是说 应该是 是说 其实是'.split()
END='一起去 行不行 你看可以吧 别弄混了 谢谢啊 帮我记一下 这样方便一点 帮我问问 这是刚确认的 时间不变 大家都知道 这事跟你说一下 我先说这么多 没有别的要求 其他的照旧 我还想再看看 你先别出去 然后再联系 还是要注意安全 这个别忘了 先别着急 等我一下 我自己来 之前已经说过了 这个你知道吧 价格不变 地点照旧 我没记错吧 你觉得行吗 我们接下来再谈 还有别的问题吗'.split()
CAUSE='天气不太好 有人还没到 刚刚通知有调整 这边还有点事 我还是有点担心 咱得先征求大家的意见 人数有变化 这个比较合适 老板刚通知我 领导刚给我回了消息 我又问了一下 朋友临时有事 附近没地方停车 需要补个证明 现场排队的人挺多的 我刚打电话确认过 这样用起来方便 孩子没人接 我得加班 你还得赶车 我想了一下 差点忘了还有个会 我刚看了一眼 你昨天没跟我说 这样时间来得及'.split()
FINAL='确定是 还是 最后选 就定 最终是 确认了是 干脆 就按 还是用 最后决定用 最后定的是 应该是 我想起来了是 已经定好了是 这次就用 最终还是 还是改成 定了就'.split()
NEUTRAL='去 送去 放到 转到 到 先去 约在 在 直接到 选 我们先去 就去'.split()


def plain(t):return (KEEP,t)
def old(t):return (OUT,t)
def cue(t):return (CUE,t)
def new(t):return (NEW,t)
def reason(t):return (REASON,t)
def carry(t):return (TRAIL,t)


class Factory:
    def __init__(self,rng,bg,nouns):
        self.r=rng
        self.bg=bg
        self.nouns=nouns

    def one(self,s):
        return self.r.choice(s.split()if isinstance(s,str)else s)

    def dice(self,p):
        return self.r.random()<p

    def select(self,v,n=3):
        return self.r.sample(list(dict.fromkeys(v)),n)

    def optional(self,table,p=.5):
        return self.one(table)if self.dice(p)else ''

    def stop(self):
        return self.one(('，','，','。','，','，','','','、','啊，','嘛，','呢，'))

    def intro(self):
        if self.dice(.3) and self.bg:
            return self.one(self.bg)+self.one('， 。 ， ，')
        return self.optional(FILL,.2)+self.optional(('，','，','，','。'),.2)+self.optional(SAY,.7)

    def end(self):
        if self.dice(.3) and self.bg:
            return self.one('， 。 ， ，')+self.one(self.bg)+'。'
        v=self.optional(END,.64)
        return ('，'+v if v else '')+('？' if v.endswith(('吗','么','吧'))else self.one(('。','。','','。','！')))

    def bridge(self,only=False):
        a=self.stop()+self.optional(FILL,.47)
        if a and a[-1]not in '，。、':
            a+=self.optional(('，',''),.75)
        u=self.one(INTERRUPT if self.dice(.64)else ERROR)
        a+=u+self.optional(('，','，','，','','。','啊，'),.89)
        if only:
            return a
        return a+self.optional(('是','是','是','是','是','那个','就','是那个','应该是','就是说','我说的是','其实是','最后选','改成'),.63)

    def frame(self,key=None):
        k=key if key is not None else self.r.randrange(13)
        obj=self.one(OBJECTS)
        job=self.one(JOBS)
        if k==0:
            cnt=self.one('件 套 桶 箱 份 组 张 个 台 盒 袋 捆 封 包 场 双 只 本 把 瓶 块 杯')
            return self.one('先拿 我需要 他们买了 准备 你给我留 再订 麻烦送 打印 给他 做了 再来'),[n+cnt for n in self.select(NUM)],obj
        if k==1:
            return self.one('约在 我们 把时间定在 就定 我准备 改到 打算 下次 周会定在 我们应该 咱们想要'),self.select(TIME),job
        if k==2:
            return self.one(NEUTRAL),self.select(LOC),self.one('找他 见面 办手续 取一下东西 集合 领钥匙 签到 先等着 办事 看看 找我 聊一下 开会 取车 汇合')
        if k==3:
            who=self.one(TITLES)
            return self.one('让 先找 通知 是 安排 麻烦 联系 给 叫一下 接待人是 之前提到的是 这里请'),[n+who for n in self.select(PEOPLE)],self.one('参加 来拿 确认 照办 处理 去办 带着 过来 负责安排 保管 先看看 跟进 说明一下')
        if k==4:
            return self.one('我想要 他看中了 先找 拿那个 定 制作 我觉得用 帮我买 做成 用那种'),[v+'色'for v in self.select(SHADES)],'的'+obj
        if k==5:
            return self.one('我们 打算 你们 他们 一起 建议大家 决定 这次 你直接 他跟我一起 我计划'),self.select(WAYS),self.one('过去 回家 过来 出门 去一趟 来这里 去那边 上班 去机场 回公司 去酒店')
        if k==6:
            return self.one('先交给 抄送 提交给 转到 接下来就是 送到 让 这次由 请 按照 他们是 直接去 交由'),self.select(TEAM),self.one('处理 负责 跟进 开会 决定 承担 安排 落实 核实 审核')
        if k==7:
            return self.one('我们讲这个 注意一下这个 我猜是 讨论一下 介绍了 我们需要 先讲 需要强调的就是 他们的 先看 你这个 他说这个 反映的是 关于这个 这个 可能是'),self.select(INFO),self.optional(('的问题','的情况','这一块','具体怎么做','这一部分','什么的','要怎么解决','吧','也很重要','是可以的'))
        if k==8:
            return self.one('要 我们说的就是 是 这里需要 我们用到了 这个词应该是 我了解到的有 我们公司负责的 之前都提过 这是 这块我觉得是 我之前说的是'),self.select(self.nouns),self.optional(('的问题','啊','是这样','这一块','方面','那个东西','的相关内容'))
        if k==9:
            fmt=self.one('第N个 第N条 N年 N号 N点 N天 N个小时 N分钟 N个人 N个部门 N个月 N楼 N周 N组 N万 N种 N页 N次')
            return self.one('这个是 有 大概需要 应该有 一共 成本算下来是 可能有 明确的是 在 说的是 讲到 我看有 估计 就是'),[fmt.replace('N',n)for n in self.select(NUM)],self.optional(('左右','的时间','就是这样的','还不够','其实就可以了','吧','会比较好','也是一样的','才行'))
        if k==10:
            return self.one('我想把东西放在 放到 移到 搬去 先去 往 她站在 放在 箱子在 我们坐在 你先走到 拿到 我把它拿去'),self.select(SIDE),self.optional(('就行','一点','的地方','一些','好一点','比较好','就够了','等一下','吧','看一下'))
        if k==11:
            return self.one('我们今天 这一块他 刚来就 等会儿再 还要去 上一次是 需要先去 我先 你明天记得去 我之前是 说的就是 我准备 还是需要 明天需要 今天先'),self.select(JOBS),self.optional(('啊','的事','吧','对吧','的时候','这件事','的情况','来着'))
        return self.one('我先给他选 买 要一份 我喜欢 你说的这个 我想要的是 我上次看到的 买的是 换 去看看 去拿 咱们说的 这个我们用的是 这边准备点'),self.select(OBJECTS),self.optional(('吧','的包装','是吧','是新的','给他们','比较好','带过去'))

    def variant(self,table):
        return self.one(table)+self.optional(('，','，','啊，',''),.4)

    def interrupted(self,verb,a,b,c,tail):
        start=self.intro()
        end=self.end()
        repeated=self.dice(.39)
        # Final value may resume the whole phrase or just the changed slot.
        lead=plain(start+('' if repeated else verb))
        first=old((verb if repeated else '')+a)
        last=(verb if repeated else '')+b
        after=plain(end)
        if self.dice(.37):
            # A repeated complement belongs to the restart.
            rep=self.optional((tail,tail,'吧','了','那个','呢','来着'),.72)
            body=[lead,first,old(rep)]
            last+=tail
        elif self.dice(.56) and tail and len(tail)<=12:
            body=[lead,first,carry(tail)]
        else:
            body=[lead,first]
            last+=tail
        return body,last,after

    def active(self,kind):
        one=self.one
        verb,(a,b,c),tail=self.frame()
        emph=self.optional(('嘛','啊','吧','呐','呀','呢','的','来着'),.21)
        close=plain(self.end())
        if kind=='same-noun':
            stem=one(HEADS)
            final=one(ENDING)
            adj=one(MODIFIER)
            a,b=one([(stem+final,stem+adj+final),(stem+final,adj+stem+final),
                     (stem+final,stem+one(HEADS)+final),(final,adj+final),
                     (stem+final,stem+final+'的'+one(TITLES))])
            verb=one('要一个 那个 需要 说的就是 他们这个 申请 到那个 咨询 负责 讨论一下 这方面的 应该属于 这边还有 就说这个 要考虑 他们这个地方有一个 联系了 一起加入了 一定要有 直接去找')
            pause=one(('，','、','，就是','，那个','，呃，','，这个','，嗯，','，应该说是','，也就是说，'))
            suffix=self.optional(('当中','那里','这一块','上面','的问题','的老师','的要求','什么的','的情况','里面','方面'),.5)
            return REPEAT,[plain(self.intro()+verb),old(a+suffix),cue(pause),new(b+suffix),close]
        if kind=='implicit':
            lead=plain(self.intro())
            pre=one('还有一个 他们就是 你说这个 有可能是 可以去 他之前 里面的 很多 比方说 那个时候 他们可以 其实我觉得 需要 有一个 我们就说 是一个 就是一些 有很多 就说这个 如果是 这个是 他们的')
            rest=one('比较好 就是可以 大概是 有可能是 可能是 在一起 要注意的 应该是 才可以 就直接 这一块 做的 也要考虑 我觉得 也可以 这一方面 的要求')
            left,right=one([(verb+a,verb+b),(a+rest,b+rest),(pre+a+rest,pre+b+rest),(pre+a,pre+b)])
            sep=one(('呃','，嗯','，呃，','就是','那个','，呃','，就是那个','是','，那个','，哦','，啊','，是','应该是','，或者说','，我是说'))
            return IMPLICIT,[lead,old(left),cue(sep),new(right),plain(tail),close]
        if kind=='number':
            head,(a,b,c),tail=self.frame(one((0,1,9)))
            if self.dice(.46):
                b=one(('四','五','六','七','八','九','十'))+one('个 份 种 位 回 件')
                a=one((b[0]+'五'+b[1:],one('两 三 四 五 六 七 八 九')+b,one('两 三 四 五 六 七 八 九')+b[1:]))
            marker=one(('','，呃','呃','嗯','啊','应该是','是','，准确的说是','，准确的是，'))
            return IMPLICIT,[plain(self.intro()+head),old(a),cue(marker),new(b+tail),close]
        if kind=='agents':
            x,y=self.select(('我','我们','你','你们','他','她','同学','老师','师傅','客户','同事','孩子','家里人','小'+one(PEOPLE),'老'+one(PEOPLE)),2)
            v=one(('帮','替','陪','带','给','叫','跟','麻烦','请','让'))
            obj=one(OBJECTS)
            if self.dice(.35):
                way=one('发给 交给 转给 还给 送给 带给 借给')
                a,b=x+'把'+obj+way+y,y+'把'+obj+way+x
                tail=''
            else:
                a,b=x+v+y,y+v+x
                tail=one('去取 去送 还 上交 报销 代收 购买 借 付')+obj
            return DIRECT,self.reverse(a,b,tail,close)
        if kind=='terminal':
            first=verb+a+tail
            second=(verb if self.dice(.7) else '')+b+tail
            prefix='' if second.startswith(verb) else verb
            if prefix:
                first=first[len(verb):]
            return DIRECT,[plain(self.intro()+prefix),old(first),cue(self.stop()+one(('哦是','哎我说的是','啊，应该是','，呃','，是','，我说的是','，那个'))),new(second),
                            cue('，'+one(ERROR[:15])),close]
        if kind=='denial':
            cue1=self.stop()+self.optional(FILL,.46)+self.optional(('，',''))+self.optional(('我','然后我','他','这个','这','就是我','那个','就是他'),.36)
            cue1+=one(('不是','不是说','不是','不是那个','不是','不是','不是说的','不是要说','不是那个什么','我是说不是'))
            rep=one((a,a+tail,a,a+emph))
            fix=one(('，是','，我是说','，是那个','，就是','，应该是','，应该是那个','，我说的是','，说的是','是','，其实是','，是说','，我指的是','，我指的是那个'))
            repeat=self.dice(.31)
            return REPEAT,[plain(self.intro()+('' if repeat else verb)),old((verb if repeat else '')+a+self.optional((tail,emph))),cue(cue1),
                           old(rep),cue(fix),new((verb if repeat else '')+b+tail),close]
        if kind=='broken':
            pre=one('其实 就是 呃 嗯 我觉得 那个 你们要 他是 我看 还有一个 这个我们 公司的人 可能是 可以 你说 应该是 我这边 现在那个')+self.optional(FILL,.4)
            part=self.optional(('的是','这个','就是这个','都需要','什么的','的话呢','是这样','来说的话','的吧','我们公司的','什么的','会特别多','的人挺多的','要去','都能去的','这个东西','这些问题'),.77)
            interrupt=self.optional(('，','，','，','。','、'),.94)+self.optional(FILL)+one(('不是','不对','不','不是那个','不是说','不，不是','不是就是','呃不','不是不是啊','不是，不是','不对，我指的是','不是，我是说这个','不是，应该是','不是那个，就是'))+self.optional(('，','，','，',''))
            return DIRECT,[plain(self.intro()+pre),old(a+part),cue(interrupt),new(b+part),close]
        if kind=='switch':
            verb,(a,b,c),tail=self.frame()
            first=verb+a+self.optional((tail,emph))
            decision=one(('后来想想','不好意思','算了','不行','哎','等会儿','等一下','等等','重新来','这样吧','就算了','唉','诶','哎呀不行','啊','不不不','哦对了','哎不是','我再考虑下','等一等'))
            fmt=one(('还是','换成','还是换成','干脆','我说的是','应该是','还是用','换成','就用','就选','我想改成','最后定','先别记，改成','重新说，'))
            return DIRECT,[plain(self.intro()),old(first),cue(self.stop()+decision+self.optional(('，','，','，',''))+fmt),new(verb+b+tail),close]
        if kind=='change':
            plan,last,after=self.interrupted(verb,a,b,c,tail)
            change=one(('还是换成','换成','最后选','我想改成','重新来，换成','不行，换成','改成','改到','改为','不如直接改为','最后就定','干脆改成','还是改用','更正为','我想换成','等下，改成','改成那个','换一下，是'))
            marker=self.stop()+self.optional(FILL,.3)+change
            return DIRECT,plan+[cue(marker),new(last),after]
        if kind=='short':
            plan,last,after=self.interrupted(verb,a,b,c,tail)
            return DIRECT,plan+[cue(self.bridge()),new(last),after]
        if kind in ('three','many','aside','return','explain'):
            plan,last,after=self.interrupted(verb,a,b,c,tail)
            multiple=kind!='explain'
            if multiple:
                first=one((self.bridge(),self.stop()+'改成',self.stop()+'改为',self.bridge(),self.stop()+'换成',self.stop()+one(FILL),self.stop()+'还是',self.bridge()))
                plan.extend([cue(first),old(self.optional((verb,),.26)+c+self.optional((emph,tail,'啊','吧'),.22))])
                if kind=='many':
                    more=one((a,b,verb+a))
                    plan.extend([cue(self.bridge()),old(more)])
            pause=self.stop()+self.optional(('等等','再等一下','哎呀','等下','哦','不是','不对','又弄错了','我想想','哎','呃','不是不是','啊','哦不对','好像也不对','唉','等一会儿','啊不','我再想想','不','等等啊'),.91)+self.optional(('，','，','。',''),.93)
            if kind in ('aside','explain'):
                cause=one(CAUSE)
                if self.dice(.38):
                    cause=(c if multiple else a)+one('不在 也忙 也不行 不方便 不够用 先不去了 今天休息 已经没了 没时间 离得远 没有空位 不太好 还在放假 赶不上 来不及 得加班 还有事 太赶了 已经满了 用完了 也要开会')
                plan.extend([cue(pause),reason(cause)])
                pause='，'
            if kind=='return':
                pause+=one(('不用动，还是','还是原来的','算了，还是','就按开始说的','不改了，就','不用改了，还是','最后决定还是','还定之前的','照原样，还是'))
                last=(verb if last.startswith(verb+b) else '')+a+last[len(verb+b) if last.startswith(verb+b) else len(b):]
            elif kind in ('three','many') and self.dice(.4):
                pause=self.bridge()
            else:
                pause+=self.optional(FINAL+CHANGE,.93)
            return (MULTIPLE if multiple else DIRECT),plan+[cue(pause),new(last),after]
        raise ValueError(kind)

    def reverse(self,a,b,tail,close):
        carryover=self.dice(.35)
        return [plain(self.intro()),old(a),carry(tail) if carryover else old(tail),
                cue(self.bridge()),new(b+('' if carryover else tail)),close]

    def negative(self,kind):
        one=self.one
        verb,(a,b,c),tail=self.frame()
        x=verb+a+tail
        y=verb+b+tail
        z=verb+c+tail
        u=self.stop()
        before=self.intro()
        after=self.end()
        if kind=='quoted':
            _,parts=self.active(one(ACTIVE))
            quote=annotate(parts)[0]
            left=one(('她的原话是','原样保留这句','举个例子，','照着读','他写的是','他说的','还有一句','这上面写着','有人问过我','标注这段','如果说','把这句打下来','他说了句','这里的'))
            a1,a2=one(('“”','「」','""','《》','‘’'))
            return left+a1+quote+a2+one(('，别动。','。','，两处都要留。','是什么意思？','，不要替他改。','是原文。','还保留着。','这句话本身没问题。','，我原样转述。'))
        if kind=='protected':
            _,parts=self.active(one(ACTIVE[:14]))
            s=annotate(parts)[0]
            return one(('逐字记录，'+s,'完整照抄。'+s,'对话内容，'+s,'按原话写，'+s,s+'前后都留着。',s+'别删前面那段。',s+'两个都要记录。',s+'这就是原话。',s+'以上内容不要整理。'))
        if kind=='hypothetical':
            s=one(('要是'+x+'，改成'+b+'怎么办','如果'+x+'不行，再改成'+b,'万一'+x+'，就换成'+b,
                   '假设'+x+'，是否还用'+b,x+'要是不方便就改到'+b,x+'，除非'+y+'才行',
                   '假如'+x+'的话要不要换成'+b,'如果'+x+'，那不是'+y+'吗','你说要是'+x+'，我说'+y+'也行',
                   x+'，万一不行，那就'+y+'，不对吗','如果不对就改为'+b+'，否则还是'+x,'只要不是'+x+'就可以'+y))
        elif kind=='alternative':
            s=one((x+'还是'+b,x+'，还是'+y+'呢',x+'或者'+b+'，最后选'+c+'吗',x+'，改成'+b+'行不行',
                   x+'还是改成'+b+'，我也不知道',x+'，要不要换成'+b,x+'，不对吧，应该是'+b+'吗',x+'？不是'+b+'吗',
                   x+'，诶，不是说'+b+'吗',x+'，不是'+b+'是'+c+'吗',x+'，不行的话选'+b,
                   x+'，改成'+b+'还是改成'+c,'你说'+x+'还是'+y,'是不是'+a+'，不是'+b,'是'+a+'，还是'+b+'，说不准',
                   x+'，还是'+y+'，还没定','也许'+x+'，也许'+y,x+'，应该是'+b+'吧，我也记不清了',
                   x+'，不对，可能是'+b+'，回头再问一下',x+'，我记得好像是'+b+'，得再确认一下'))+'？'
        elif kind=='reported':
            s=one(('一开始'+x+'，后来改成'+b,'之前'+x+'，这次改为'+b,'之前说'+x+'，现在还是'+y,
                   '上周'+x+'，我们今天改成'+b,'原先计划'+x+'，临时改成'+b+'了','前面的'+x+'，后面的改成'+b,
                   '去年'+x+'，今年才'+y,'之前'+x+'，不是说'+b+'已经改成'+c+'了么','当时'+x+'，过几天'+y,
                   '他们以前'+x+'，后来又换成'+b,'从'+a+'改成'+b+'之后，还要改成'+c+'吗',
                   '刚开始'+x+'，后来改为'+b+'，最后定的是'+c,x+'那件事没办成，昨天改成'+b+'了'))
        elif kind=='list':
            s=one((x+'，还有'+b+'也要',x+'，另一个'+y,x+'，不对的地方就改成'+b,
                   '第一次'+x+'，第二次'+y,'一个'+x+'，一个'+y,'既要'+x+'，也要'+y,
                   x+'，'+b+'，'+c+'都要',a+'、'+b+'、'+c+'都有','一是'+x+'，二是'+y,
                   x+'，'+y+'，'+z,x+'，请把另一条改成'+b,'第一个'+x+'，最后一个改成'+b,
                   a+'和'+b+'，最后选了'+c,'有的'+x+'，还有的'+y,'有人'+x+'有人'+y))
        elif kind=='contrast':
            s=one(('不是'+x+'，而是'+y,'不是说'+x+'，是'+y,'这不是'+a+'，是'+b,'我不是'+x+'，我只是'+y,
                   '我说的不是'+a+'是'+b,'并不是'+x+'，而应该是'+y,x+'，不是'+b,
                   x+'，不，'+y+'也不行',x+'不是'+y+'的意思',x+'，不是说'+b+'不好',
                   x+'不是'+b+'，这两个你得分清楚',x+'没有错，不是'+b+'才对',x+'就行，不能再改成'+b,
                   '他说的不对，应该是'+x,x+'，不太对啊，'+y+'也不对',x+'，我不是说'+b+'就可以了',
                   x+'，不对的是'+b,'是'+a+'不是'+b,'宁可'+x+'也不'+y,'不能说'+x+'不对，'+b+'也可以',
                   '这不是'+x+'，是'+y+'不是'+z,'不应该'+x+'，应该'+y))
        elif kind=='voices':
            s=one(('他说'+x+'，我说'+y,'我想'+x+'，他说不对，应该是'+b,'你说'+x+'，他说不是，应该是'+b,
                   '她说'+x+'，不对，我说的是'+b,'可能你觉得'+x+'，我们认为应该'+y,'我主张'+x+'，他还是'+y,
                   '甲：'+x+'。乙：不对，应该是'+b,'他要'+x+'，我还是'+y,
                   '我说'+x+'，他改成'+b,'他问'+x+'，我说不是，是'+y,
                   '一个人说'+x+'，另一个说应该是'+b,'你想'+x+'，我觉得'+b+'也可以'))
        elif kind=='cancel':
            s=one((x+'，改成'+b+'？不用改了',x+'，改成'+b+'，算了，先不定',x+'，不对，'+b+'也不对',
                   x+'，应该是'+b+'，算了，刚才的话当我没说',x+'，改成'+b+'只是个想法',
                   x+'，别换成'+b,x+'，不改成'+b,x+'，算了，还是先不改了',x+'，不是'+b+'，别写反了',
                   x+'，换成'+b+'也没用',x+'，等等，我刚才说错了吗',x+'，改为'+b+'的话先告诉我',
                   x+'，改成'+b+'这件事要等他确认',x+'，不是，'+y+'都别记了',x+'，等会儿改成'+b+'吧，开玩笑的'))
        elif kind=='repeat':
            s=one((x+u+x,x+u+one(FILL)+u+x,x+u+a+'这个事情我再说一下',verb+verb+verb+a+tail,
                   x+'，不对不对，你听错了',x+'，不是不是，你先听我说',x+u+one(ERROR)+'吗',
                   x+'，哦不，这是怎么回事',a+'，'+b+'，怎么办',a+b+'，这是两种不同的',x+'，'+one(CAUSE),
                   x+'，不，我不觉得',x+'，应该是这样的',x+'，改一下排版就可以了',x+'，不对的是这个地方'))
        else:raise ValueError(kind)
        return before+s+after

ACTIVE=['short']*7+['denial']*3+['broken']*3+['terminal']*2+['agents']*2+['change']*2+['switch']*2+['many','return','three','three','three','three','aside','aside','explain','explain','explain','same-noun','same-noun','implicit','implicit','implicit','number','number']
NEGATIVE='contrast contrast repeat cancel voices alternative alternative hypothetical list reported quoted protected'.split()


def corpus(work,parent):
    _,ref,observed,roles,proof=material(work,parent,'conference19')
    words,_,_=lexicon(work,parent)
    pool=[w for w,n,pos in words if n>=100 and len(w)<=5 and pos in ('n','vn','nt')]
    rng=random.Random(SEED)
    days=sorted({z['day']for z,g in zip(ref,roles)if g=='train'})
    rng.shuffle(days)
    count=max(1,round(len(days)*.085))
    assert len(days)>count
    rng.shuffle(pool)
    n=max(200,len(pool)//10)
    assert len(pool)>n+500
    for side in ('valid','train'):
        valid=side=='valid'
        day=set(days[:count] if valid else days[count:])
        subset=[heard[0] for row,heard,g in zip(ref,observed,roles)
                if g=='train' and row['day'] in day and 9<=len(heard[0])<=90
                and re.fullmatch('[一-鿿，。？！、；：…]+',heard[0])]
        rng.shuffle(subset)
        bg=[s.strip('，。？！、；：…') for s in subset if 9<=len(s)<=26
            and not re.search('不是|不对|应该是|改成|口误|换成',s)]
        assert len(bg)>=8
        nouns=pool[:n] if valid else pool[n:]
        yield (side,proof,Factory(rng,bg,nouns),subset,dict(nouns=fingerprint(nouns),background=fingerprint(bg),
               day=fingerprint(sorted(day)),days=len(day),available=len(subset),phrases=len(bg)))


def build(work,parent,root,train,valid):
    seen=set()
    tokens={}
    counts={}
    info={}
    rows={}
    for side,proof,gen,plain_rows,meta in corpus(work,parent):
        size=valid if side=='valid' else train
        other=tokens.get('valid',set())
        this=tokens[side]=set()
        counts[side]=count=Counter()
        examples=rows[side]=[]
        info[side]=meta
        def add(text,mode,tags,kind):
            if not 9<=len(text)<=94 or re.search(r'[\r\n\t]',text):
                return
            out=render(text,tags) if mode else text
            if not out or (mode and (len(out)<6 or h(text)==h(out))):
                return
            a,b=h(text),h(out)
            if a in seen or a in other or b in other:
                return
            this.update([a,b])
            seen.add(a)
            count[kind]+=1
            examples.append([text,mode,tags])
        for s in plain_rows:
            if len(examples)>=size//21:
                break
            if not re.search('不是.{0,6}是|改成|换成|不对|口误|说错|改为|等会',s):
                add(s,SAME,[KEEP]*len(s),'natural')
        while len(examples)<size:
            if gen.dice(.445):
                kind=gen.one(NEGATIVE)
                text=gen.negative(kind)
                add(text,SAME,[KEEP]*len(text),'neg-'+kind)
            else:
                kind=gen.one(ACTIVE)
                mode,parts=gen.active(kind)
                text,tags=annotate(parts)
                add(text,mode,tags,kind)
        gen.r.shuffle(examples)
        print(side,size,len(this),meta['days'],meta['available'],count,flush=True)
    assert not tokens['train']&tokens['valid']
    root.mkdir(parents=True,exist_ok=False)
    save(root/'examples.json',rows)
    save(root/'registry.json',{k:sorted(v) for k,v in tokens.items()})
    doc=dict(seed=SEED,source=proof,groups=info,counts=counts,sizes={k:len(v)for k,v in rows.items()},
             sourceCode={p:digest(Path(__file__).with_name(p+'.py'))for p in ('turnspan19','turnpairs19','dataset19')},
             sha=digest(root/'examples.json'),registry=digest(root/'registry.json'))
    save(root/'manifest.json',doc)
    return doc


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Assertions required')
    p=argparse.ArgumentParser()
    p.add_argument('work',type=Path)
    p.add_argument('parent',type=Path)
    p.add_argument('name')
    p.add_argument('--train',type=int,default=114000)
    p.add_argument('--valid',type=int,default=6600)
    a=p.parse_args()
    build(a.work,a.parent,a.work/a.name,a.train,a.valid)

