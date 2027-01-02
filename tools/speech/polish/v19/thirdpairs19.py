"""Training-only continuation for interrupted Mandarin clauses.

These examples mix truncated starts, anaphoric echoes, shifted adjuncts,
shared actions and argument reversals. Whole natural contexts come only
from the train dates of the acoustic corpus. Pair generation is seeded
and independent of the transcripts used to measure the product.
"""
import random,re,sys
from pathlib import Path
from collections import Counter
from field19 import data,digest,save,load,fingerprint,h
from turnpairs19 import (Factory,corpus,plain,old,new,cue,reason,carry,NUM,TIME,
                         PEOPLE,TEAM,SIDE,CAUSE,SAY,OBJECTS,JOBS,FINAL,LOC,TITLES,WAYS,
                         HEADS,MODIFIER,ENDING,ERROR,FILL,CHANGE,SHADES)
from turnspan19 import (annotate,render,KEEP,OUT,TRAIL,CUE,NEW,SAME,DIRECT,MULTIPLE,REPEAT,IMPLICIT)
from realpairs19 import (Conversations,ACTION,QF,ROLES,CORRECT,LINKS,MODE,PARTICLES,TRAPS)
from dataset19 import lexicon

SEED=190617
TIMES='今早 下午 明早 下个月 星期一 晚上 后天 明天 月底 放学后 周末 早晨 一会儿 这周六 年前 下班前 中午 昨天早上 这两天 这次'.split()
ACTORS=['我','他','你','他们','她','我们','孩子','经理','同学','姐姐','司机','同事','工作人员','你们']
ACTS='帮 替 帮着 代替 给 让 陪 陪同 带 跟着 负责帮 叫 请'.split()
PAIR='同学们 同事 那位代表 小朋友 家人 家长 主任 助理 老人 她父亲 他妈妈 妹妹 亲戚 部门负责人 这个老师 那个同学 朋友'.split()
TEMPORAL='一阵 一会儿 一段时间 一段日子 几周 一年 三个月 两年 三天 半个月 一小会儿 几年 两个星期 好几天 几天 一两年 一个月 好一阵 两个月'.split()
PIVOT='这个 我觉得 你看啊 就是 我们这边的话 就是说 还有一个就是 我说的就是 啊 然后 还有 我刚才就是 本来这个 你像 比方说 比如说 就这样吧 然后呢 现在的 这一块的话 反正就是'.split()
CLASS='个 批 间 支 只 件 份 种 项 套 组 盒 双 台 轮 袋 片 张 位 把 次'.split()
MEASURE='遍 次 个 份 瓶 层 页 下 趟 轮 套 圈 组 张 箱 颗 步 片 行 场 袋'.split()
MODAL='打算 能够 还可以 可以 应该 能 需要 会 想 还得 应该要 还是要 得 可能要 都要 一定要 去 先 再 就 要 可以去 都可以 你可以 我想'.split()
LINKER='哎不 诶不是 嗯不对 不对 不 啊不 嗯不是 不是不是 不是啊 等会儿 等一下 哎不对 哦不对 不是那个 不是 不好意思 抱歉 我嘴瓢了 哎我又错了 说反了 记错了'.split()
OUTER='的那个 的时候 就可以了 就行 这一块 这边 是吧 之后 以前 以后 完成之后 那些人 就好了 之前 当中 可以吧 为主 这些事情 就得 这方面 都可以 可能是 应该是 这样的 要求是 需要的 那块 我觉得 吧 这一次 之前的 的话'.split()
CHANGE2='是 应该是 我是说 是那个 就是 就是那个 就那个 那个 这个 是这个 我指的是 我刚才说的是 我想说的是 其实是 就是说 就应该是 就是这个 我要说的是 说的是 我说的是'.split()
FINAL2='还是 最后 到底就 就选 确定要 那就 干脆 最后还是 改成 改为 换成 最终还是 确定是 还是改成 确定就选 最后定的就是 决定用 确认是 其实是 最后要'.split()
ENDED='交给大家了 这个不错 这个就是 我个人觉得是这样 我也不是太清楚 之前都提到过 你先看看 我们待会儿再讲 你听一下 剩下的不变 然后就是大家都可以 再看一下 有的地方就会有 你看呢 这是第一点 这是个问题 咱们就分两批 那边还有不少 好吧 好的 行 反正我是觉得 就这样吧 对对对'.split()
REASONS='时间不方便 临时停运了 路上堵车 要下雨了 已经满了 都没空 买完了 现在关门了 今天没了 可能赶不上了 还有人要来 又来了几个人 这边不能停车 刚收到消息 那个要加钱 那边没开 我刚才看了一下 他有点事 一会儿还要上课 今天出差了 我们那天还有事情 刚才说错了 现在已经来不及了 可以再多一个'.split()
ERR='我说错了 是我说反了 好像说反了 诶我说岔了 我记混了 我记反了 刚才我算错了 刚刚我记错了 真是说混了 不好意思我说错了 刚才讲错了 哦我记错了 我口误了 刚才口误 我刚才嘴瓢了 说顺嘴了 说快了 搞反了 我给说反了 顺序说错了 刚刚讲反了 记错了啊'.split()

class Conversation(Conversations):
    def intro2(self):
        one=self.one
        if self.dice(.28):return self.intro()
        x=one(PIVOT)
        if self.dice(.16):x=x[:1]+x
        if self.dice(.36):x=one(FILL)+one(('，',''))+x
        return x+one(('，','，','','','啊，','的话，','。'))

    def end2(self):
        if self.dice(.36):return self.end()
        stop=self.one(('。','。','。','。','？','','，','！'))
        return self.one(('，','，','。','啊，','嘛，','，就是','，嗯，'))+self.one(ENDED)+stop

    def br(self):
        z=self.one(('，','，','，','。','，','，呃，','啊，','，嗯，','，哎，'))
        tag=self.one(LINKER if self.dice(.75)else ERR)
        return z+tag+self.one(('，','，','，','','。'))+self.optional(CHANGE2,.45)

    def formal(self,kind):
        o=self.one
        a,b,c=self.select(self.nouns,3)
        q,w,e=self.select(NUM[:24])
        actor1,actor2=self.select(ACTORS,2)
        intro=self.intro2()
        end=self.end2()
        act=o(ACTION)
        obj=o(OBJECTS)
        aux=o(ACTS)
        date=o(TIMES)
        rel=o(ROLES)
        if kind=='agent':
            carried=self.optional(obj,.74)
            tag=o(('去','来','帮忙','负责','过去','过来','先','到时候','就是','再去','亲自去','亲自来'))
            intro+=self.optional(('请','麻烦','还是','明天','那就','应该是','就算是','一会儿','就是','今天','只有','要不','你看'))
            if self.dice(.6):
                return DIRECT,[plain(intro),old(actor1),carry(date+tag+act+carried),cue(self.br()),new(actor2),plain(end)]
            return DIRECT,[plain(intro),old(actor1+date+tag+act+carried),cue(self.br()),new(actor2+date+tag+act+carried),plain(end)]
        if kind=='flip':
            tag=o(('去','来','给','再','要','应该','就是','当时','','那会儿'))
            tail=act+obj+self.optional(('一下','的','这件事','的时候','那件事情'),.27)
            link=o(('，不，','，哦不对，','，哎，','，等一下，','，呃，','。','，'))+o(ERR)+'，'
            intro+=self.optional(TIMES)
            return DIRECT,[plain(intro),old(actor1+aux+actor2+tag),carry(tail),cue(link),
                           new(actor2+aux+actor1+tag),plain(end)]
        if kind=='retain':
            method=o(('用','靠','拿','按','根据','参考','按照','依照','参照','沿着','借助'))
            count=q+o(MEASURE)
            left=method+a
            right=method+b
            suffix=self.optional(self.nouns,.36)
            v=act+suffix
            return DIRECT,[plain(intro+obj),old(left+v),carry(count),cue(self.br()),new(right+v),plain(end)]
        if kind=='specify':
            q1=o(ROLES)
            q2=o(PAIR)+o(('家的','的','那边的','里面的','那里的','身边的','一起的','认识的'))+o(ROLES)
            base=self.optional(('这个','他','那位','我的','她','他的','还有一个','这是','刚才那个'))
            v=o(('过去','来到','看到','要','找','给','去','有','希望','参加','收到了','需要','介绍','在'))+self.optional(self.nouns,.54)
            rep=o((q1+o(('那里','家里','家','那边','认识','带来','旁边'))+'的'+o(ROLES),q2))
            return DIRECT,[plain(intro+base),old(q1+v),cue(self.br()),new(rep+v),plain(end)]
        if kind=='staged':
            z,(a,b,c),tail=self.frame(o((0,1,2,4,5,9,10)))
            reason1=self.optional((b,),.18)+o(REASONS)
            repeat=self.dice(.35)
            left=z if repeat else ''
            v=[plain(intro+(''if repeat else z)),old(left+a)]
            if self.dice(.52) and tail:v.append(carry(tail));tail=''
            v.extend([cue(self.br()),old(b+self.optional(('吧','嘛','啊'),.2)),cue(o(('，','，等等，','，哦，','。','，呃，','，等会儿，')))])
            v+= [reason(reason1),cue(o(('，','，我想想，','，嗯，'))+o(FINAL2)),new(left+c),plain(tail+end)]
            return MULTIPLE,v
        if kind=='connector':
            a,b,c=self.select(LOC)
            head=o(('从','走','到','在','往','从','在','去','要去','到那个'))
            v=o(('过来','进去','上楼','出去','离开','进入','出来','过去','然后再说','下来','开始','见面','集合','会合'))
            return DIRECT,[plain(intro),old(head+a+v),cue(self.br()),new(o(('走','去','在','从','到'))+b+v),plain(end)]
        if kind=='later':
            n,t,u=self.select(TIMES)
            x=o(JOBS)
            topic=self.optional(LOC,.84)
            site=o(('去','到','在','先去'))
            return DIRECT,[plain(intro),old(n),carry(site+topic+x),cue(self.br()),new(t),plain(end)]
        if kind=='timeparts':
            start=o(('凌晨','早上','中午','下午','晚上','上午','大概','','今晚','明早'))
            m=o(('十五','二十','三十','零五','二十五','四十','五十'))
            t=o(('一','两','三','四','五','六','七','八','九','十','十一','十二'))+'点'
            time=o((t+'半',t+m+'分',t+'差一点',t+'多钟'))
            w=o(('从','到','大概','就是','如果','咱们','我说的是','他们','基本上'))
            x=o(JOBS)+o(('之前','的时候','以后','以前','当时','之后','那段时间'))
            return IMPLICIT,[plain(intro+w+start),old(t+x),cue(o(('，','啊，','，就是','呃','，呃，'))),new(t+o(('到','至'))+time+o(('','之间'))+x),plain(end)]
        raise ValueError(kind)

    def speech(self,kind):
        o=self.one
        a,b,c=self.select(self.nouns)
        act,alt,v=self.select(ACTION)
        near=o(MODAL)
        tail=o(OUTER)
        intro=self.intro2()+self.optional(PIVOT,.3)
        end=self.end2()
        obj=o(OBJECTS+self.nouns[:250])
        mid=o(('，','，呃，','，呃','啊，','，嗯，','呃','，','，就是','啊',''))
        pause=self.optional(('，呃，','，呃','，','啊，','嗯','呃'),.42)
        if kind=='verb':
            m=o(('不是那个，就是','哦，不是，就是','，不是我指的是','，不是，是那个','不对，应该是','，不对，','，不是那个，应该是','不是呃，就是','，然后，哎，不是，应该是','，我说错了，'))
            return DIRECT,[plain(intro+near),old(act+obj),cue(m),new(alt),cue(self.optional(('那个','这个','这些'),.55)),new(obj),plain(tail+end)]
        if kind=='verbal':
            m=o(('，呃，','，呃','呃','，嗯，','啊呃','啊，应该是','，我是说','哦不，','，呃，应该是'))
            return IMPLICIT,[plain(intro),old(near+act+obj),cue(m),new(near+alt+obj),plain(tail+end)]
        if kind=='start':
            pref=o(('打算在','就是在','然后就到','我准备在','当时在','我们去','在','从','在这个','去那个','就在'))
            head=o(LOC)
            rel=o(('去','到','从','往','来','在','从那个','去那个','去这个','就在','往这个'))
            flag=o(('，不，','，不是说','嘛，不是说','，呃，不是，','嘛，哦，不是说','啊，不对，那个不是','，呃，应该不是','嘛，哎，不是，应该不是'))
            m=o(('，是','，应该是','，我是说','，我指的是','，是要','，就是'))
            if pref.endswith(('那个','这个')):prefix,rem=pref[:-3],pref[-3:]
            else:prefix,rem=pref[:-1],pref[-1:]
            return REPEAT,[plain(intro+prefix),old(rem+head),cue(flag),old(head),cue(m),new(rel+head+o(JOBS)),plain(end)]
        if kind=='full':
            t=o(('接下来','一会儿','这边','然后会','先','就','大概','我们要','他们会','一般去','我们还得','得','这个','我看得'))
            z=o(('去','到','交给','留给','安排给','选','作为','定在','给','考虑','介绍','准备','选择','投给','邀请'))
            first=o(('，就是他','，然后我','，那个','，呃，我','，哦，','，不是，我','。我','，','，嗯','，他','，我说的','，就是'))
            m=first+o(('不是','不是那个','说的不是','不是说','不是这个','是说不是','这不是','不是'))
            last=o(('，就是','，是','，我是说','，我指的是','，应该是','，就是那个','啊，就是','。是','，是那个'))
            return REPEAT,[plain(intro+t+z),old(a),cue(m),old(a),cue(last),new(b),plain(tail+end)]
        if kind=='clipped':
            job=o(('去','到','做','准备','发','选','用','定','搞','买','出','找','订','租','写','看','建','加','换','开'))
            unit=o(('一个','一份','一套','一点','几份','几个','一些','这种','这一类','一批'))
            next1=o(('选','定','做','找','收集','选择','申请','设计','规划','看','准备','拟','安排','留'))
            wrong=job+unit
            cue1=o(('，我不是','。然后我不是','，就是他不是','，然后不是说','，呃，我的意思不是','，不是那个','，哦，不是','，不是'))
            cue2=o(('，我指的是','，我是说这个','，就是','，就是说','，就是那个','，我指的是那个','，我说的是','，不是说错了，是'))
            return REPEAT,[plain(intro+near),old(wrong+a),cue(cue1),old(a),cue(cue2),new(next1+o(('一个','几个','几个几个','一些','两份','一份','三份','一张','一种'))+b),plain(end)]
        if kind=='recent':
            around=o(('之前','前','这','最近这','后面','之后','过去','上个','近'))
            s=o(('两年','三天','几天','几个月','两天','一周','两个月','两个星期','三个月'))
            t=o(('一段时间','几天','一段','几年','几个月','一阵子','两个月','半个月','一段日子'))
            return IMPLICIT,[plain(intro),old(around+s),cue(o(('','','呃','，呃，','，就是'))),new(around+t),plain(o(('我们','有','不是','在','有个','我去','他们说','有一个','他参加了','刚好'))+a+end)]
        if kind=='calendar':
            n,t=self.select('一 二 三 四 五 六 七 八 九 十 十一 十二'.split(),2)
            unit=o(('月底','月初','月份','月中旬','月的时候','号','号左右','月份的时候','月份吧','日那天'))
            prefix=o(('现在','今天','这次','日期是','已经是','本来是','应该是','大概是','估计到','安排到','就是','现在才','刚到'))
            return IMPLICIT,[plain(intro+prefix),old(n),cue(pause),new(t+unit),plain(end)]
        if kind=='typed':
            n,t=self.select('两个 三个 四个 五个 六个 七个 八个 九个'.split(),2)
            x=o(OBJECTS+ENDING+HEADS)
            return IMPLICIT,[plain(intro),old(n),cue(o(('','','，','呃','嗯'))),old(t+x),cue('，'),new(t+x),plain(o(('就是','，那么','，分别是','，其中','，第一项','，其实'))+self.one(ENDED)+end)]
        if kind=='stammer':
            v=o(HEADS)
            short=o((v[:1],obj[:1],a[:1]))
            return IMPLICIT,[plain(intro+near),old(act+act+o(('一些','一些那个','一个','几种','一下','一个那个','一份','一些那个什么'))),cue('，'),
                             new(alt+o(('一些','一个','几种','一份'))),cue(self.optional(('那个','这个'),.72)),
                             old(short),new(v+o(ENDING)),plain(end)]
        if kind=='scope':
            v=o(('由','到','给','从','是','参加','作为','在','送给','交给','对','考虑','授予','推荐给'))
            prep=o(('拿这个','当做一个','作为一种','作为一个','作为','用作','当作一种','作为这个','用作一个'))
            intro+=o(('把这个','把那个','将我们的','把这些','拿这个'))+obj
            return IMPLICIT,[plain(intro),old(prep),cue(mid),old(prep+a+v),cue(mid),new(o(('当作','作为','当成','用作','看成'))+b+v),plain(o(ROLES)+end)]
        if kind=='contrast':
            s=o(('会更多','多一点','可能太长','实在太高','比较多','有点少','会很少','能好一些','不会太多','比较麻烦','更划算','比较少','会大一些','就够了','会特别少'))
            marker=o(('，不对，','，哦不是','哦，不是，','，不是','，不对，是','，不是，','，呃不，'))
            return DIRECT,[plain(intro),old(a+s),cue(marker),new(b+s),plain(end)]
        if kind=='repeat':
            t=o(('上来就','当时就','刚才就','那时候就','原来就是','一开始就是','那会儿就','应该是','我觉得是','就是这个'))
            z=o(('到时候就','当下就','那天就','马上就','现在就','后来就','那次就','一开头就','当年就'))
            phrase=o(('联系','改成','给他','直接','安排','留在','选了','想到','报给','写下','交给'))
            return IMPLICIT,[plain(intro+near),old(t),cue(o(('','，','呃','哦，','，那个'))),new(z+phrase+a),plain(end)]
        raise ValueError(kind)

    def controls(self,kind):
        o=self.one
        verb,(a,b,c),tail=self.frame()
        name,who=self.select(ROLES,2)
        q,w,e=self.select(self.nouns)
        p=self.intro2()
        v=self.end2()
        m=o(('，','，呃，','，嗯，','。','、','啊，','，那个','，就是','，他'))
        neg=o(('不是','不','不是那个','不是说','不对','不是用','就不是','不是要','并不是','都不是','不一定是'))
        if kind=='negative':
            k=o(('在用','的原因','有优势','有要求','有问题','在做','比较多','能做到','多','有补贴','的能力','的水平','的事情','上去','负责','这阵子','的人','自己买'))
            return p+verb+q+k+m+neg+w+k+v
        if kind=='debate':
            return p+name+o(('说','建议','提出','就说','说的','要求'))+verb+a+tail+m+who+o(('觉得','说','喊','他说','她说'))+neg+'，'+o(CHANGE2)+b+v
        if kind=='reported':
            return p+name+o(('上次','原本','刚才','当年','刚刚','之前','以前'))+o(('对我说','说','提出','说过','跟我讲','告诉我','讲','在说'))+verb+a+tail+self.br()+b+v
        if kind=='state':
            return p+o(('现在是','之前是','他之前用','这次就','我说的一直是','问题是','以前是'))+a+m+neg+b+o(('了','那个','的说法','呢','那次','的话','的那一次','啊'))+v
        if kind=='multiple':
            m=o(('，','、','和','，呃，','及','跟','以及','。'))
            small=o(HEADS)+o(ENDING)
            big=o((o(MODIFIER)+small,small[:2]+o(MODIFIER)+small[2:]))
            return p+verb+small+m+big+o(('都可以','都有','和别的单位','是两回事','也需要','各要一个','要单独核算','都要介绍','有差别','两类','是不同的','那边也要','都报了'))+v
        if kind=='parallel':
            a,b=self.select(ACTORS,2)
            mod=o(MODAL)
            tag=o(OBJECTS)
            return p+a+mod+o(ACTION)+tag+m+b+mod+o(ACTION)+tag+v
        if kind=='delayed':
            return p+verb+a+tail+self.br()+b+'，'+o(('先别改','这个不是最后决定','没人确认过','别按这个记','当没听到','先放着吧','还要商量','等公司同意','等下再定','等那边核实','到时候再说','我不决定','也不是最终版','后面再定'))+v
        if kind=='conditional':
            return p+o(('要是','如果','万一','假如','只要'))+o(CAUSE)+m+verb+a+tail+o(('不对的话','，不对，','不合适就','如果不对','如果说错了','，如果不对，','，不对的话，'))+o(FINAL2)+b+v
        if kind=='topics':
            small=o(ENDING)
            return p+q+small+o(('介绍','就说','的要求','那块','可以了','有一个','太多了','你看看','很多'))+m+w+small+o(('我们','这块','他主要是','可以考虑','不需要','也有','比较多'))+v
        if kind=='numbers':
            unit=o(QF)
            n,t=self.select(NUM[1:16],2)
            return p+verb+n+unit+m+o(('大概','或者','甚至','还是','或者最多','最多','最少','到','不对吗','不也就','和','也可能是','下次','应该够了还有','另有'))+t+unit+tail+v
        if kind=='falsecue':
            k=o(('不对外','不对吗','不是不是这个意思','不代表','不是那个意思','不是真的','不一定要','不好说','也不是不想','又不可能','不是他','不对我','不对劲','不就是','不对吧','不是我说','不是吧'))
            return p+verb+a+tail+m+k+o(('的','啊','嘛','，就是','，应该是','就是'))+b+v
        if kind=='copy':
            return p+o(('再念一遍','逐句写下来','帮忙练一下','照原样记','请写原话','复制这段','我刚才听到的','录音里说','录音里是这样说的','主持人宣布'))+'，'+verb+a+tail+self.br()+b+v
        if kind=='time':
            s,t=self.select(TIMES,2)
            x=o(JOBS)
            return p+verb+s+x+m+t+x+o(('也可以','也有时间','都有','另外算','都有安排','没有问题','是一组','有区别','还要做','还得看情况','一起报名','选哪个'))+v
        return self.trap(o(TRAPS))

FORMAL='agent flip flip flip retain retain specify staged staged staged connector later timeparts'.split()
SPEECH='verb verbal verbal start full clipped recent calendar typed stammer scope contrast repeat full'.split()
CONTROL='negative negative debate reported state multiple parallel conditional topics numbers falsecue copy time delayed inherited inherited'.split()


def build(w,parent,folder,source):
    original=load(source/'manifest.json')
    assert original['sha']==digest(source/'examples.json') and original['registry']==digest(source/'registry.json')
    old0=load(source/'examples.json')
    registry0=load(source/'registry.json')
    corp={s for s,n,tag in lexicon(w,parent)[0]if len(s)in (2,3,4,5) and tag in ('n','vn','nt') and n>=35}
    outside={h(z['expected']) for data0 in ('aishelltrain','speech19')for z in data(w,data0)}
    rows={}
    hashes={}
    total={}
    sources={}
    used=set()
    seen=set()
    for side,proof,base,phrases,meta in corpus(w,parent):
        val=side=='valid'
        g=Conversation(random.Random(SEED+int(val)),base.bg,base.nouns)
        g.prepare(corp,phrases)
        size=7800 if val else 124000
        forbidden=used|outside|set(registry0['train' if val else 'valid'])
        sources[side]=meta
        choices=rows[side]=[]
        keys=hashes[side]=set()
        counts=total[side]=Counter()
        def record(text,mode,tags,kind):
            if not 7<=len(text)<=94 or re.search(r'[\r\n\t]',text):return
            target=render(text,tags) if mode else text
            if not target or len(target)<5 or bool(mode)==(h(target)==h(text)):return
            x,y=h(text),h(target)
            if x in seen or x in forbidden or y in forbidden:return
            choices.append([text,mode,tags])
            keys.update((x,y))
            seen.add(x)
            counts[kind]+=1
        prior=old0[side][:]
        g.r.shuffle(prior)
        for text,mode,tags in prior[:int(size*.29)]:
            record(text,mode,tags,'previous-'+str(mode))
        while len(choices)<size:
            z=g.r.random()
            if z<.46:
                kind=g.one(CONTROL)
                text=g.controls(kind)
                record(text,SAME,[KEEP]*len(text),'control-'+kind)
                continue
            if z<.68:
                kind=g.one(FORMAL)
                mode,parts=g.formal(kind)
            elif z<.96:
                kind=g.one(SPEECH)
                mode,parts=g.speech(kind)
            else:
                kind=g.one(('measure','narrow','clause','repeat-left','when'))
                mode,parts=g.fragments(kind)
            text,tags=annotate(parts)
            record(text,mode,tags,kind)
        used.update(keys)
        g.r.shuffle(choices)
        print(side,size,dict(Counter(z[1]for z in choices)),len(keys),flush=True)
    folder.mkdir(exist_ok=False)
    save(folder/'examples.json',rows)
    save(folder/'registry.json',{k:sorted(v)for k,v in hashes.items()})
    save(folder/'manifest.json',dict(source=proof,prior=digest(source/'manifest.json'),seed=SEED,
         sha=digest(folder/'examples.json'),registry=digest(folder/'registry.json'),groups=sources,counts=total,
         sizes={k:len(x)for k,x in rows.items()},sourceCode={s:digest(Path(__file__).with_name(s+'.py'))for s in
            ('thirdpairs19','realpairs19','turnpairs19','turnspan19','dataset19')}))


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Checks required')
    w,p=map(Path,sys.argv[1:3])
    build(w,p,w/sys.argv[3],w/'editsMix')

