"""Natural contexts and adversarial restarts for speech plan adaptation.

Only the Qwen drafts from training days supply the natural surroundings.
Each simulated interruption has a complete inverse edit. Implicit repairs
require a parallel phrase. Negative examples keep whole instructions,
changes across time, contrasts, lists, quoted mistakes and competing plans.
"""
import random,re,sys
from pathlib import Path
from collections import Counter,defaultdict
from field19 import data,digest,save,load,fingerprint,h
from turnpairs19 import (Factory,corpus,plain,old,new,cue,reason,carry,NUM,TIME,
                         PEOPLE,TEAM,SIDE,CAUSE,SAY,OBJECTS,JOBS,FINAL,LOC,TITLES,WAYS,
                         HEADS,MODIFIER,ENDING,ERROR,FILL,CHANGE,SHADES)
from turnspan19 import (annotate,render,KEEP,OUT,TRAIL,CUE,NEW,SAME,DIRECT,MULTIPLE,REPEAT,IMPLICIT)
from dataset19 import lexicon

SEED=1903010
DENIAL='错误 不对 不正确 不能 忘记了 不是 不是说 不合适 没有 说错话的 并不是 不对劲 不好办'.split()
PIVOTS='那个 那个啥 这个 这个事 我们这边 就我们那个 你说的 就是这个 我们说的 我说这个 好像是 等于说 应该是 要求是 我是说 这儿有一个 就是那个 我们这块 主要是 因为这个 我们现在是 你看就说 你想 像这个 这个就是 我就觉得 这里面有个 他这是 你看 他说那个 咱们打算 就是 这种 还有一个 具体是 现在 我们的 我觉得应该是'.split()
CORRECT='哎不 嗯不 哦不 啊不 诶不 啊不是 哦不是 诶不是 不是 不是 不对 不对不对 也不对 嗯不对 哎不对 诶不对 哎呀不是 哦对不起 我弄错了 我说岔了 我记反了 我说错了 不好意思说错了 我好像记岔了 刚才口误 我说反了 等一下说反了 讲反了 哎我说错了'.split()
ECHO='我指的是 我是说 我想说的是 就是说 就是这个 我说的是 我是讲 是那个 就是那个 就这个 是 应该是 是这个 是那个 是说 就是 是这个那个 准确的说是'.split()
CUE0='准确地说 精确说 说得更准确一点 具体的 应该说 更具体地说 应该是 准确的是 应该叫 就是 也就是 说具体点 说完整一点'.split()
PARTICLES='啊 嗯 嘛 呢 呀 这 那 那个 吧 那个嘛 来着 啦 是吧 对吧'.split()
LINKS='我们可以 他们的 还可以 就可以 这个地方 这么多 我们说的 这个新的 一些 相关的 很多 现在这个 会有 都有 或者一个 大概有 有一个 一件事就是 个别 有的 有些'.split()
QF='个 项 份 批 组 种 只 张 间 栋 台 套 盒 部 次 轮 根 公里 分钟 年 棵 匹 集 户 把 名 位 家 吨 件 公斤 条 人'.split()
ROLES='选手 顾问 经理 队长 负责人 班长 客户 同学 司机 店员 主管 服务员 教师 同事 主持人 代表 教练 工程师 亲戚 外地人 演员 工作人员 新人 邻居 旁观者 观众 志愿者 家长 舅舅 叔叔 爸爸 妈妈 女儿 表姐 妹妹 哥哥 弟弟 朋友 同事 家属'.split()
ACTION='送 还 拿 回 收 领 报 销 贴 写 改 订 交 取 看 开 修 买 分 发 摆 摘 做 洗 找 选 画 带 寄 换 展示 核对 检查 处理 卖 运输 捐 拍 每天发'.split()
PLACE='会议室 阅览室 服务台 值班室 教室 仓库 墙面 橱窗 窗帘 展架 衣柜 门口 车间 座位 桌面 地址 收件处 工位 乘客 画室 订单 练习册 教材 包装 文件 牌子 请柬 背景'.split()
SELECT='靠北 朝南 靠左 靠右 靠过道 靠里面 靠外边 靠窗户 靠中间 大号 加大号 亮一点 深一点 旧款 新款 大的那种 手工做 本地 便宜一点 最厚 最小 最好看 短款 稍微宽点 四方 圆形 方形 横版 竖版 普通 加急 靠前 靠后 靠边'.split()
EXCUSE='钱不够 有人不方便 家里有事 大家都同意 天气有变化 当天有比赛 还有时间 他那会儿要工作 现在忙不开 司机要晚到 他来不了 想过了 我最后确认一下 刚和那边通过电话 他们刚才说过了 我家人还要用 我看这边没有人 客人催得紧'.split()
MODE='送到 送往 改到 交给 放到 寄给 写在 提交到 交到 报到 发给 发往 算在 分给 还给 送给 借给 搬去 挪到 摆到 挂在 放在'.split()


class Conversations(Factory):
    def prepare(self,words,utterances):
        nouns=set(words)
        self.spoken=[]
        self.lines=utterances
        for t in utterances:
            if re.search('不对|改成|换成|我指的是|不是|口误|讲错|说错',t):continue
            hits=[]
            for i in range(len(t)-1):
                for n in (5,4,3,2):
                    if i+n<=len(t) and t[i:i+n] in nouns:
                        hits.append((i,i+n))
                        break
            if hits:
                self.spoken.append((t,hits))
        assert len(self.spoken)>40

    def quote(self):
        q=self.one(('，','，','。','','，','、'))
        v=self.optional(FILL,.4)
        return q+v+(self.optional(('，','，',''))if v else '')

    def flip(self):
        return self.quote()+self.one(CORRECT)+self.one(('，','，','，','。','，','，','，',''))+self.optional(ECHO,.32)

    def real(self,kind):
        one=self.one
        text,places=one(self.spoken)
        i,j=one(places)
        before,correct,after=text[:i],text[i:j],text[j:]
        wrong=one(self.nouns)
        if wrong==correct:wrong=one(self.nouns)
        a,b=before,after
        if kind=='expand':
            add=one(MODIFIER+HEADS)
            name=one((add+correct,correct+add+one(ENDING),correct[:1]+add+correct[1:]))
            tail=re.match(r'[一-鿿]{0,3}',b)[0]if self.dice(.46)else ''
            br=one(('，','、','，','，呃，','，那个，','，就是说，','啊，','，'+one(CUE0)+'，'))
            return REPEAT,[plain(a),old(correct+tail),cue(br),new(name+tail),plain(b[len(tail):])]
        if kind=='deny':
            cue1=self.quote()+self.optional(('然后我','就是他','我','这','他','就是','这儿','那个'),.33)
            cue1+=one(('不是','我不是说','不是那个','不是说','不是','不是那个什么','不是不是','说的不是'))
            cue2=one(('，是','，我是说','，就是','，是那个','，应该是','，我说的是','，呃，应该是','，我指的是','，就是那个，'))
            return REPEAT,[plain(a),old(wrong),cue(cue1),old(wrong),cue(cue2),new(correct),plain(b)]
        if kind=='resume':
            pre=re.search('[一-鿿]{0,5}$',a)[0] if self.dice(.67)else ''
            post=re.match('[一-鿿]{0,5}',b)[0]if self.dice(.67)else ''
            if len(pre)+len(post)<3:
                return DIRECT,[plain(a),old(wrong),cue(self.flip()),new(correct),plain(b)]
            br=one(('，呃，','啊，','，嗯，','呃','，那个','是','就是那个','，应该是','，应该说是'))
            return IMPLICIT,[plain(a[:len(a)-len(pre)]),old(pre+wrong+post),cue(br),new(pre+correct+post),plain(b[len(post):])]
        if kind=='interrupt':
            br=self.quote()+one(('不，不是，','不是那个，','不是，就是','不是，','不是不是啊，就是，','不对，就','不不不，','不是我指的是','啊，不是说这个，应该是','哦，不是，是'))+self.optional(('','那个','这个','呃，'))
            return DIRECT,[plain(a),old(wrong),cue(br),new(correct),plain(b)]
        if kind=='drop':
            link=one(('，呃，不，','，不是，','啊，不对，','。不，是','，嗯不是','，诶不是','，不不，','不是那个，就是'))
            prefix=correct[:self.r.randint(1,len(correct)-1)]
            return DIRECT,[plain(a),old(wrong+prefix),cue(link),new(correct),plain(b)]
        if kind=='feedback':
            return MULTIPLE,[plain(a),old(wrong),cue(self.flip()),old(one(self.nouns)),cue(self.flip()),new(correct),plain(b)]
        return DIRECT,[plain(a),old(wrong),cue(self.flip()),new(correct),plain(b)]

    def fragments(self,kind):
        one=self.one
        pre=self.intro()
        if self.dice(.44):pre+=one(PIVOTS)
        end=self.end()
        h0,g,k=self.frame()
        x,y,z=g
        if kind=='repeat-left':
            short=one(LINKS)
            long=one(('都是','应该是','这一块','来说','就有','这个事','应该有','我们','这方面','这个时候','他们会','了之后','的流程','的部分','的工作','和这个','的时候','要注意','的要求'))
            mid=one(('','是','，呃，','，','就是','，就是','，嗯，','呃','啊，'))
            return IMPLICIT,[plain(pre),old(short+x+long),cue(mid),new(short+y+long),plain(k+end)]
        if kind=='measure':
            x,y=self.select(NUM[1:10],2)
            qty=one(QF)
            tail=one(OBJECTS+HEADS+ENDING)
            approx=one(('差不多有','是','我看有','咱们的','我们是','得有','之前有','估计需要','最后就是','应该有','就是这个','大概','总共','一共是','差不多','他们有'))
            b=y+qty
            a=one((x+qty,x+qty,x+y+qty,y+x+qty,x+qty,y+'十'+qty,'十'+y+qty))
            mid=one(('','','','呃','啊','，呃','是','，是','，就是','，准确的是，'))
            rep=self.optional(('，'+b+tail,'，'+b+tail+'的话','，'+b+'啊','。一共'+b),.35)
            return IMPLICIT,[plain(pre+approx),old(a),cue(mid),new(b+tail),plain(rep+end)]
        if kind=='when':
            a,b=self.select(TIME,2)
            v=one(JOBS)
            rep=one(('之前','开始','的时候','的','以后','的话','就开始','那会儿','这一天','期间','开始之后'))
            b=one((a+'到'+b,a+one(('中午','上午','下午','晚上','早上')),b))
            action=self.optional((v,''),.55)
            return IMPLICIT,[plain(pre),old(a+action+rep),cue(self.quote()),new(b+action+rep),plain(end)]
        if kind=='narrow':
            adj=one(MODIFIER+HEADS)
            head=one(HEADS)
            noun=one(ENDING+TITLES)
            tail=one(('这边','的问题','这一个','怎么处理','的话','里面','当中','这个方面','要考虑到','这件事','的那个','就可以','时候','是什么','要不要','的需求','的部分','的工作','','',''))
            l,r=one(((head+noun,adj+head+noun),(head+noun,head+adj+noun),(noun,adj+noun),
                     (noun,head+noun),(noun,head+adj+noun)))
            br=one(('，','，','，','、','，呃，','，嗯，','，应该是','那个','，那个','，就是','，说准确点就是'))
            return REPEAT,[plain(pre),old(l+tail),cue(br),new(r+tail),plain(end)]
        if kind=='clause':
            a,b=self.select(self.nouns,2)
            post=one(('会比较多','的话','这方面','可能会','要高一点','就少了','可能比较大','这个事','负责','的选择','来做','在那里','的细节','在用','的区别'))
            shared=self.optional(('整个','在','去','这个','那个','现在','这儿','就'),.48)
            oldword=self.optional(('在','去','用','有','就是','那种','做','给'),.32)+a+post
            newword=b+post
            m=one(('，不是','，不，是','，呃不，','不是那个，就是','，不是那个','，不是，我指的是','，应该说','，不是，是','，不对，应该是','，啊，不对，'))
            return DIRECT,[plain(pre+shared),old(oldword),cue(m),new(newword),plain(end)]
        raise ValueError(kind)

    def concrete(self,kind):
        one=self.one
        a,b,c=self.select(SELECT)
        ss,tt,uu=self.select(PEOPLE)
        q,r,u=self.select(NUM)
        v=one(ACTION)
        noun=one(OBJECTS)
        action=one(JOBS)
        bg=one(('','今天','早些时候','一会儿','请','麻烦','你帮我','你','我们','我先','这次就','下次再','等天晴','晚点儿','等我到了再','最好是','有空的话就','周末你','麻烦你把','我请你'))
        before=self.optional((self.intro(),),.59)
        after=plain(self.end())
        def once(prefix,w,z,tail='',link=''):
            return DIRECT,[plain(before+prefix),old(w),carry(tail),cue(link or self.flip()),new(z),after]
        if kind=='suffix':
            count=one(('个','把','件','份','套','台','张','只','间','组','批','批新的','本','箱','盒','包','款','种','块'))
            phrase=one(('买一','先给我留一','给他们挑一','我想选一','准备两','我要一','取一','做一','先寄一','挑三','选一','我需要一','麻烦借一'))+count
            return once(phrase,a+'的',b+'的',noun)
        if kind=='index':
            a,b=self.select(NUM[:24],2)
            suffix=one(('号','组','幢','栋','层','处','排','楼','班','家','次','项','场','批','号的','类'))
            at=one(('坐在','到','给我留','订','先到','赶去','约在','安排在','分到','排到','记录','去','先找','去那边的'))
            return once(bg+at,a+suffix,b+suffix,one(PLACE)+self.optional(JOBS,.7))
        if kind=='method':
            prop=one(('用','选','换','拿','按','照着','参考','对着','依照'))
            a,b=self.select(OBJECTS,2)
            tails=one(('写一下','包起来','做个样子','选一次','试两次','再测一下','看一遍','写一份','操作一遍','包两下','跑一圈','试试看','做一下','盖着','包装','拍一张','演示一次','调整一下'))
            return once(bg+one(PLACE),prop+a,prop+b,tails)
        if kind=='relative':
            person=one(('他','自己','你','你们','我','她','他们','咱们'))
            x,y=self.select(ROLES,2)
            obj=one(OBJECTS)
            cue1=self.quote()+self.optional(('哎，','哦，','呀，','嗯，'),.5)+'不是'
            cue2=one(('，是','，应该是','，我是说','，是那个','，就是','，说的是','是','，我指的是'))
            return REPEAT,[plain(before+bg+v),old(x),carry(one(('去那里','来一趟','回家','过来','到'+one(LOC),'去'+action,'一下','买'+obj))),
                cue(cue1),old(x),cue(cue2),new(y),after]
        if kind=='condition':
            f=one(('如果来得及','没人的话','要是停了','等风小些','要是哪天不忙','如果天晴','等她回来','看完电影','听完报告','要是快递到了','下雨的话','一旦决定了','只要方便','没问题的话','路上要是堵了','等我结束','要是人齐了','要是想参加'))
            m=one(('那就','咱就','就','直接','还是先','请','先','你先','我就','再'))
            s,(x,y,z),tail=self.frame()
            return once(f+m,s+x,s+y,tail)
        if kind=='direction':
            x,y=self.select(['我','他','她','您','你','咱们','他们','我们','老'+ss,'小'+tt,*ROLES],2)
            how=one(('替','给','叫','帮','陪','让','跟','送','接','找','请','带'))
            adj=self.optional(('今天','下午','一会儿','上午','多','顺手','等会儿','再','来','可以','去','请'),.4)
            q=one(('去','帮忙','一起','负责','去帮忙','帮着','去给他们','代为','过来'))
            return once(bg,x+adj+how+y+q,y+adj+how+x+q,v+noun,self.quote()+one(('不是，','不对，','我说反了，','我讲反了，','哎弄反了，','哎搞错了，','说反了，','我把顺序弄反了，','不，我记反了，')))
        if kind=='order':
            time=one(TIME)
            op=one(('上去','过去','出门','先去','去','先','记得去','来','来帮忙','到那边','帮忙'))
            x,y=self.select(['我','你','他','她','小'+ss,'老'+tt],2)
            if self.dice(.45):
                return once(bg,x+time+op+v,y+time+op+v,noun)
            return once(bg+time,x+op+v,y+op+v,noun)
        if kind=='contact':
            return once(bg+one(('给','向','寄给','抄送给','记到','先去找','跟','请','告诉','麻烦','去找')),ss+one(TITLES),tt+one(TITLES),v+noun)
        if kind=='multiple':
            head,(x,y,z),tail=self.frame()
            h1=self.optional((head,),.39)
            fill=self.optional((tail,),.38)
            value=one(CAUSE+EXCUSE)if self.dice(.55)else ''
            return MULTIPLE,[plain(before+bg),old(head+x),carry(fill),cue(one((self.flip(),self.quote()+'改成',self.quote()+one(FILL),self.quote()+'换成'))),
                 old(h1+y+self.optional(('吧','了','啊'))),cue(self.quote()+self.optional(('等一下，','哎，','等等，','啊，不，','等会，','算了，','啊不，','不行，','我想了下，'),.65)),
                 reason(value),cue(('，' if value else '')+one(FINAL)),new(head+z+('' if fill else tail)),after]
        if kind=='triple':
            x,y,z=self.select(LOC+SIDE)
            act=one(MODE)
            topic=bg+one(OBJECTS+PLACE)
            dest=one(('确定','干脆','还是','我决定','就','最后','那就','最后决定','还是改成','就直接'))
            return MULTIPLE,[plain(before+topic),old(act+x),cue(self.quote()+self.optional(('换成','不，','先改到','不对，','我说的是'),.77)),
                             old(y),cue(self.quote()+one(('等下，','算了，','不对，','等等，',''))+dest),new(act+z),after]
        if kind=='because':
            head,(x,y,z),tail=self.frame()
            note=one((one(CAUSE+EXCUSE),x+one(('我有事','还得开会','要陪孩子','还要上班','今天不在','已经满了','有点远','不好去','请假了','来不及','没票了','人太多','他们要用','太麻烦了','赶不上','没办法','也不方便','有点忙','不够'))))
            return DIRECT,[plain(before+bg),old(head+x),carry(tail),cue(self.quote()+one(('等一下，','哎不，','忘了，','等等，','不对，','哎，','啊，','哦，','不行，','哦不，','不，',''))),
                           reason(note),cue('，'+self.optional(('干脆','还是','最后','那就','那还是','就先','那','直接','我决定'),.73)),new(head+y),after]
        if kind=='late':
            v,(x,y,z),tail=self.frame()
            how=one(('，哦，','，哎，','，是','，应该是','，我记得是','，其实是','，什么，','，啊是','，哎，是'))
            return DIRECT,[plain(before+bg),old(v+x+tail),cue(how),new(v+y+tail),cue('，'+one(ERROR[:16])),plain('，'+x+one(('不在','已经走了','放在家','已经有了','不用去','我没有','还没到','我知道了'))),after]
        raise ValueError(kind)

    def trap(self,kind):
        one=self.one
        u,(a,b,c),tail=self.frame()
        t=one(OBJECTS)
        x=u+a+tail
        y=u+b+tail
        z=u+c+tail
        start=self.intro()
        end=self.end()
        if kind=='instruction':
            stem=one(('我们','那那个','准备','具体要','应该','麻烦你','就','谁把','请','这次','我来','你不能','我不会','可以','帮忙','尽量','建议','记得','不要','你看能不能','能不能','他们打算','就打算','能否','决定','要求'))
            act=one(('换成','改成','改到','换回','改为','调到','写成','改写成','变成','从','换为','改称'))
            note=one(('这个','之前那个','咱们的','里面的','新的','他讲的','这个，','那个就是','这部分的','原先的',''))
            a,b=self.select(self.nouns if self.dice(.65)else OBJECTS,2)
            mid=one(('','就','准备','呢要','，换一下，','，就是','先','，要','，看能不能','，试一下','，我们','给我','直接'))
            return start+stem+one(('把','先把','那个','我把','把那个','准备把','让人把','把这','给他把'))+note+a+mid+act+note+b+end
        if kind=='ordinary':
            trap=one(('不对外','不对内','不对称','不对等','不对任何人','不对头','不对吧','不对呀，','不小心','不然','不是说','不是因为','不是在','不管','不是不能','也不是说','不是特别','不是没有','不一定','不一定是','不是每个','不代表','我不认为','而不是','并不是','不清楚','不记得','不知道','不是所有的','不合适的话','不是光','不想','不太好','不需要换成','等一下就','等等啊你','等一会我再','等一下他会','换成什么','等我一下我','等一下你','等到','等等看','等会我有事','等会儿你','等一下先','不妨','没说错'))
            return start+x+self.quote()+trap+y+end
        if kind=='discourse':
            mid=one(('，不是说','，也不是说','，而不是说','，不是说要','，不需要','，我不是说','，不是让你','，不对的地方是','，不是因为','，我说的不是','，咱不能说','，也不一定','，不一定是','，我并不是','，也不用','，也不是','，并不代表','，不是有个','，不是每次','，不，不代表','，不一定说','，不是要反对','，不是想','，不需要再','，不一定是那个','，这不是说','，不是说那个','，不是那个意思'))
            return start+x+mid+y+one(('不重要','不好','做不到','要改掉','以上的人','没必要','不能做','有问题','可以不做','就一定对',''))+end
        if kind=='later':
            return start+one(('原来','以前','最初','有人说','本来说','通知上是','原计划','去年的话','昨天','刚才有人说','当初','他要求','她是','他们那时候','之前','我当时','甲方','她以为','我们听说'))+x+self.flip()+y+one(('，后来才知道的','，他是这么说的','，只是个想法','，这是一个例子','，两种说法我都听过','，你记得吗','，还有别的说法','，别急着改','，这两件事不一样','还没商量好','，要怎么选','，我也不确定','这句话','，那时候我们都在场','，我照原话转告','，这段记完整','，有这个说法吗'))+end
        if kind=='future':
            return start+x+self.quote()+one(('等他来了','下次','到时候再','后面的','第二天','下周','过几天','用完了','接着','到了再','今天的话','另外一个','发完了再','看情况再','等排好了','原来是','这一次','过一会儿','下一批','新的一批','等确定以后再','他想','他们要','明天再','如果有空','要不要','我当时打算'))+one(('改成','换成','改到','改为'))+y+end
        if kind=='add':
            return start+x+self.flip()+b+one(('也要','还得一起去','也不能少','也一样','也是','也回来','也得准备','还要加上','两边都要','两个都得有','也要给一份','也需要','也得拿','的也得算','也应该','是另外的','是不同的','两个名字都记','都要留着'))+tail+end
        if kind=='ambiguity':
            f=one((a+b,a+'、'+b,a+'，'+b,a+'或'+b,a+'，呃，'+b,a+'和'+b,a+'还是'+b,a+'，就是'+b,a+b+c))
            return start+u+f+one(('都行','两个','之间','都不行','这个范围','两边','吧我不太记得了','有啥区别','我都去过','两个都要','都记得','都可以问一下','还没定','都不够','两种方案','我再想想','我不敢确定','差不多吧','各来一个','不一样的','分别的','是两件事','都不是','不分先后','各一份'))+end
        if kind=='echo':
            head=one(MODIFIER)+one(HEADS)+one(ENDING)
            other=one(MODIFIER)+head
            tail=one(('都行','两个都要','是两边的','他俩不一样','各一份','的区别','都在这里','是另外一个','不要弄混了','那个也在','各拿两份','，两份都要','一个在楼上','一个在楼下','也有','不能混为一谈','是两个项目','不同的','，分别记','一起去','是两个名字','不要合并'))
            return start+head+one(('，','、','，就是','，啊，','。还有','，另外，','，呃，','或','和','跟','、还有'))+other+tail+end
        if kind=='joint':
            return start+one(('今年','我们之前','已经','对，就是这次','接下来就是想','那你先','这个是那个','先让他','他说要','你先让他','下次先','按要求'))+x+self.quote()+one(('这次','会不会','还是要','也可以用','下个月','咱们再','他认为','以后','如果有变化就','你要','到时候','他们会','她觉得','就得','也有可能','你刚才说','实际是','也就是说'))+y+end
        raise ValueError(kind)

RAW='real deny expand resume interrupt feedback drop'.split()
STRUCTURED='suffix suffix index method relative condition direction order contact multiple multiple triple because because late'.split()
RUNS='repeat-left measure measure when narrow narrow clause clause'.split()
TRAPS='instruction instruction ordinary discourse later future add ambiguity echo joint'.split()


def build(w,parent,folder,source,broad):
    old=load(source/'manifest.json')
    assert digest(source/'examples.json')==old['sha'] and digest(broad/'examples.json')==load(broad/'manifest.json')['sha']
    former=load(source/'examples.json')
    inherited=load(broad/'examples.json')
    history=load(source/'registry.json')
    table=set(v for v,n,pos in lexicon(w,parent)[0] if 2<=len(v)<=5 and n>=35 and pos in ('n','vn','nt','nz','ns'))
    # The inherited rounds contain verbatim negatives from other ASR
    # training speakers. Keep the edit adaptation's natural backgrounds
    # confined to the declared meeting days.
    inherited_refs={h(z['expected'])for k in ('speech19','aishelltrain')for z in data(w,k)}
    counted={}
    rows={}
    registry={}
    used=set()
    seen=set()
    info={}
    for side,proof,base,phrases,meta in corpus(w,parent):
        valid=side=='valid'
        g=Conversations(random.Random(SEED+int(valid)),base.bg,base.nouns)
        g.prepare(table,phrases)
        info[side]=dict(contexts=len(g.spoken),**meta)
        expected=9100 if valid else 158000
        counts=counted[side]=Counter()
        values=rows[side]=[]
        entries=registry[side]=set()
        other=inherited_refs|set(history['train' if valid else 'valid'])
        def append(text,mode,tags,group):
            if not 7<=len(text)<=94 or re.search(r'[\r\n\t]',text):
                return
            target=render(text,tags)if mode else text
            if not target or len(target)<5 or bool(mode)==(h(text)==h(target)):
                return
            x,y=h(text),h(target)
            if x in seen or x in used or y in used or x in other or y in other:
                return
            seen.add(x)
            entries.update((x,y))
            values.append([text,mode,tags])
            counts[group]+=1
        v=former[side][:]
        g.r.shuffle(v)
        for text,mode,tags in v[:int(expected*.28)]:
            append(text,mode,tags,'source'+str(mode))
        batch=inherited[side][:]
        g.r.shuffle(batch)
        for text,mode,at in batch:
            if len(values)>=int(expected*.42):break
            if not mode:
                append(text,SAME,[KEEP]*len(text),'inherited-hold')
                continue
            i,j,k,u,v=at
            if len(text[j:k])>10 or re.search('[，。！？?!,.、；：;]',text[j:k]+text[i:j]):
                continue
            tags=[KEEP]*i+[OUT]*(j-i)+[TRAIL]*(k-j)+[CUE]*(u-k)+[NEW]*(v-u)+[KEEP]*(len(text)-v)
            if render(text,tags)!=text[:i]+text[u:v]+text[j:k]+text[v:]:continue
            append(text,DIRECT,tags,'inherited-edit')
        while len(values)<expected:
            coin=g.r.random()
            if coin<.425:
                kind=g.one(TRAPS)
                text=g.trap(kind)
                append(text,SAME,[KEEP]*len(text),'trap-'+kind)
                continue
            if coin<.64:
                kind=g.one(RAW)
                mode,parts=g.real(kind)
            elif coin<.88:
                kind=g.one(STRUCTURED)
                mode,parts=g.concrete(kind)
            else:
                kind=g.one(RUNS)
                mode,parts=g.fragments(kind)
            text,tags=annotate(parts)
            append(text,mode,tags,kind)
        used.update(entries)
        g.r.shuffle(values)
        print(side,len(entries),len(values),dict(Counter(q[1]for q in values)),len(g.spoken),flush=True)
    folder.mkdir(exist_ok=False)
    save(folder/'examples.json',rows)
    save(folder/'registry.json',{k:sorted(s)for k,s in registry.items()})
    save(folder/'manifest.json',dict(seed=SEED,sha=digest(folder/'examples.json'),registry=digest(folder/'registry.json'),
         source=proof,groups=info,sizes={k:len(x)for k,x in rows.items()},counts=counted,
         sourceCode={k:digest(Path(__file__).with_name(k+'.py'))for k in ('realpairs19','turnspan19','turnpairs19','dataset19')},
         reused={k:digest(v/'manifest.json')for k,v in [('source',source),('broad',broad)]}))


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Checks required')
    w,parent=map(Path,sys.argv[1:3])
    build(w,parent,w/sys.argv[3],w/'editsA',w/'round5/text-revision')

