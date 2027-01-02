"""Robust editing. Keep the speaker's last confirmed assignment, context and explanation."""
from pathlib import Path
import random,re,sys
from dataset19 import SEED,lexicon,h,Samples
from corrections19 import (make,cue,slots,NUM,FOOD,PEOPLE,OBJECT,PLACE,PERIOD,TIME,ACTION,
                       GUARD,NEG_END,REST,AMBIG,FILLERS,split,words,INTRO,LANG,HOUR,COLOR,DIRECTION)
from variety19 import (spoken,natural_negative,wrap,noise_repair,realistic,HARD,
                       MULTI,NEW,SIMPLE,clean_tail)
from field19 import load
ACK=split('啊不|哎不对|哦不是|不对|是我弄反了|哦我说错了|刚才口误|我收回前面那句|呃这不对|说反了|讲得不准确|我又说岔了|应该说|等等|等等我想一下|我重新说一次|讲反了|不对不对|等一下啊|说错了|错了错了|害我又讲错了|上句作废|是我把顺序弄错了|哎呀我念颠倒了')
RESUME=split('再说一次|重说一遍|我再讲一遍|重新说|刚说的作废|我重新来|前一句算了|重来啊|我从头说|上句不算|刚才的别算|刚才那句不对|我说反了|重新开始|上一条作废|我再念一次|我们重来')
FINALS=split('最后还是|最后决定|就定|确定|最后要|最终决定|最后改成|确定用|最后选|我想了想就|还是|按最新的|最终|确定是|这次说准了|算了还是|改主意了选|到底还是|想想还是|我决定|就按|最终要|那就')
DOUBT=split('刚才我练习了两遍|我说的是原话|这段是录音|两个版本都行|上面是演示|大家说呢|两种你选哪个|这个还得再问|两个都可以|你选哪个呢|两个选项都要|其实我还想问问|等我通知再改|那句话是他的|还不确定这个|还是得再想想|前面那条别动|下次再定|等确定下来再说|拿不准还是|要不算了|这是两个例子|都可以先留着|我得重新确认|先别选|两个都不要|有两个地点|你定吧|先照说的记录|一句都别落|我拿不定主意')
REMARK=split('跟以前一样|我来就可以|明天就要用|这个是确定的|就听你的|别叫错|照常出发|那天比较忙|我们都商量过了|先问一下组里|她会提前过去|记得早点来|当心别迟到|时间已经确定|我把两个说反了|这次我没有记错|顺便把别的也带上|他已经过来了|别太晚|其他照旧|也不用太着急|先别锁门|只有这个有空|别给弄混了|这次应该没问题了|别耽误正事|到时候再说吧')
PERSON=PEOPLE+words('小王 小周 小陈 阿杰 小刘 老魏 大鹏 小胡 小林 小林姐 老吴 我 你 他 我们 你们 他们 你同事 那个人 对方 表哥 他们家那位 组长')
ACT=words('订票 改稿 打扫 洗衣服 整理材料 参加 布置会场 来拿 去看电影 代班 打电话 拿东西 出去 接人 做饭 上台 发言 出门 起床 到场 出发 坐班 看店 接手 开门 报名 复印 再来 上课 领队 来做 收拾 带路 帮忙 等我 去一趟 进门 签到 开场 检查一下 集合')
REORDER=split('刚才把人说反了|我刚刚说反了|我搞混了|我刚把这两个弄反了|哦不对|讲颠倒了|位置反了|顺序反了|两个名字说错了|刚才一紧张说反了|搞错了|我弄反了|说颠倒了|我又把顺序记错了|我讲错了|我想说的是|呃不|啊不对|说反了说反了')
ECHO=split('是|应该是|换成|改成|那就|我想说|其实是|就|我说的是|要|重新说|应该说|改为|是要|咱们改成|只有|是说')
DELAY=split('等一下|等会儿|等等|算了|不行|抱歉|不对|不是|啊不|停一下|错了|等一等|等会|等下|哎算了|算了算了|我再想想|我说的不是这个|其实不是|不对不对|重来')
CITATIONS=split('他刚才说|我在举例|我只是问|当时说|刚听见人说|转述一段|有人说|你不要说|举例来说|他自己说|她跟我说|你是不是说|录音里说|他说的就是|听见她说|上面写着|台词是|要是我说|只是在念|这句话原样记|书里是|原话是|他当时说|照着抄|举个例子')
CLAUSE=split('还没定|没事|他就到了|我先去看看|先别急|都安排好了|我就回来|正常就行|你先忙|那你说吧|然后再回去|让我看看|我在等车|这不对劲|我回家以后再说|我有别的事|那个先放着|说错了就改|我们先回去|你是不是忘了|真不对劲|时间不多了|等我看完再说|上一句别删|过两天再去|那种不太好|说的是别人|我记得没错|前面那个也可以|而是请他来|这只是个例子|有时间再说|也得看情况|他们还没来|我还得问下')
def frame(rng,lex):
    pick=rng.choice
    lead,verb,pool,tail=slots(rng,lex)
    if rng.random()<.35:
        lead=pick(['','就','咱们','那咱们','大家','我想','我','他','部门','明天你','等他们来了就','要是不下雨就','如果能赶上就','这回','那个'])
        verb,pool,tail=pick([
            ('请',PERSON,pick(ACT)),('给',PERSON,pick(OBJECT)), ('安排',PERSON,'来'+pick(ACT)), ('让',PERSON,pick(ACT)),
            ('在',PLACE,pick(ACT)),('到',PLACE,'去'+pick(ACT)),('去',PLACE,'接'+pick(PERSON)),('带',OBJECT,'给'+pick(PERSON)),
            ('',TIME+HOUR,pick(ACT)),('打算',ACTION,''),('买',FOOD,'给'+pick(PERSON)),('选',COLOR,'的'+pick(OBJECT)),
            ('用',LANG,'来讲'),('从',PLACE,'出发'),('会',ACT,''),('还是',DIRECTION,'')])
    a,b,c=rng.sample(list(dict.fromkeys(pool)),3)
    return lead,verb,a,b,c,tail
def generate_one(rng,lex,lines):
    pick=rng.choice
    R=rng.random
    lead,op,a,b,c,tail=frame(rng,lex)
    act=pick(ACT)
    thing=pick(OBJECT)
    person,other=rng.sample(PERSON,2)
    f=pick(FILLERS) if R()<.48 else ''
    pen=pick(['，','，','，','。','，',',','；',''])
    comma=pick(['，','，','，',',','、','',''])
    prompt=pick(ACK+NEW)
    pre=lead+op
    old=a
    move=''
    link=pen+f+prompt+comma
    repl=b
    end=''
    tag=pick(words('pair pair reverse restart restart carry carry attachment subject subject condition count count center name number quantity same verb verb also short confirm confirm repeat multi multi triple last signal full switch swap'))
    if tag in ('pair','reverse'):
        pre=pick(['','这次','明天','活动当天','我说的是','如果可以，','接下来','我们就','如果他在家，','分工这样，'])
        L,R0=rng.sample(ACT if tag=='pair' else PLACE,2)
        conj=pick(['，','，','、','和','然后',''])
        v=pick(['','来','负责','去']) if tag=='pair' else pick(['在','去','到','先到'])
        old=person+v+L+conj+other+v+R0
        repl=other+v+L+conj+person+v+R0 if R()<.5 else person+v+R0+conj+other+v+L
        link=pen+f+pick(REORDER)+comma
    elif tag=='swap':
        one,two=rng.sample(OBJECT,2)
        v1,v2=rng.sample(words('给 拿给 带给 留给 送给 递给'),2)
        pre=pick(['这回','咱们把','明天',''])
        old=one+v1+person+'，'+two+v2+other
        repl=one+v1+other+'，'+two+v2+person
        link=pen+f+pick(REORDER)+comma
    elif tag in ('restart','full'):
        pre=''
        old=lead+op+a+tail
        link=pen+f+pick(RESUME)+comma
        if R()<.72:
            repl=lead+op+b+tail
        else:
            ll,vo,aa,bb,cc,tt=frame(rng,lex)
            repl=ll+vo+aa+tt
    elif tag=='subject':
        pre=pick(['关于这件事，','那就','待会儿','咱们改成','这次','培训班那边','周末',''])
        old=person+act
        repl=other+act
        end='，'+person+pick(['还有事','负责别的','不在家','临时请假了','有别的安排','去'+pick(ACT)])
    elif tag=='condition':
        pre=pick(['假如','要是','如果','只要','等到'])+pick(['大家都有空','你有时间','报名的人多','他同意','那天不忙','天气好','他来了','还有空位','他们过来','能赶上'])+pick(['，就','就','的话，','的话咱们就','，那就'])+lead
        old=op+a+tail
        repl=op+b+tail
        end=pick(['，没空就算了','，不行就下次','，否则不变','，着急的话可以提前',''])
    elif tag in ('count','quantity'):
        pre=pick(['我需要','你买','拿','订','给我留','你帮忙带','帮我准备','先送来','取','买了','请换','给我装'])
        x,y=rng.sample(NUM,2)
        unit=pick(words('件 盒 个 份 支 罐 包 把 组 张 瓶 杯 辆 本 箱 双 套 顶 两 斤 公斤 碗'))
        old=x+unit
        repl=y+unit
        move=pick(FOOD+OBJECT)
        end=pick(['就行','就好','才对','就够了','吧','','',''])
        if tag=='quantity':
            repl=pre[-1:]+repl
            old=pre[-1:]+old
            pre=pre[:-1]
    elif tag in ('carry','attachment','short'):
        move=tail or pick(['的那一款','那种就好','给'+person,'到场','都可以','这边','的那份','以后','的'+thing,'的时候','去'+act])
        if R()<.45:
            pre=lead
            old=op+a
            repl=op+b
        end=pick(['才对','就好','吧','就可以了','没错',''])
    elif tag in ('same','verb','also','switch'):
        pre=lead
        old=op+a+tail
        repl=op+b+tail
        if tag=='also':
            end='，'+a+pick(['是上次的','留到明天','那天没有时间','是另一个','我还得去看看','暂时不用'])
        if tag=='switch' and len(op)>1 and tail:
            repl=pick(['请','带','找','送','换','给','到','去','让'])+b+tail
    elif tag in ('center','name','number'):
        pre=lead
        if tag=='number':
            num1,num2=rng.sample(NUM,2)
            unit=pick(['号门','号楼','点半','点','件','层','楼','位','十分钟','天','箱','号'])
            op=pick(['站在','乘','留','等','打算','是','大约'])
            a=num1+unit
            b=num2+unit
        old=op+a+tail
        repl=op+b+tail
        link=pen+f+pick(['上句说错了','我刚才说成'+a+'了','刚才说的'+a+'不对','我说的是另外一个','我刚把'+b+'讲成'+a+'了','是我说岔了','我说的那个不算','刚才记错了','是我把名字弄混了','是我记错数字了'])+comma
    else:
        pre=lead
        old=op+a+tail
        repl=op+b+tail
        if tag=='signal':
            link=pen+pick(['我再看一下','我忘了还有'+person,'我算错了','等我看一下时间','这个不行了','临时有事','他那天没空','好像来不及','看错了','记错了'])+'，'+pick(['改成','还是','换成','决定','就','应该是'])
        elif tag in ('multi','triple','last'):
            common=op if R()<.72 else ''
            pre+=op if not common else ''
            old=common+a+tail
            repl=common+b+tail
            if tag=='last':
                link+=common+c+tail+pick(['，','。'])+pick(['不行','这也不好','这个也不合适','这个也不行','不对不对','我重新看了下','等下','我决定了','都不行','不行不行','我再想想','算了'])+'，'+pick(FINALS)
            else:
                link+=common+c+tail+pick(['，','。'])+pick(MULTI+ACK)+comma+pick(['','',pick(FINALS)])
            end=pick(['吧','，这次确定了','，就这么定','就好','，其他照旧','',''])
        else:
            link=pen+f+prompt+'，'+pick(['按记录','看了一下','还是','更正一下','清单上写的','我刚又确认过','刚才我没看清楚','刚才记错了','按之前的约定'])+comma
            if tag=='repeat':
                link+=op+c+tail+pen+pick(REORDER)+'，'
    if R()<.23 and tag not in ('last','triple','multi','signal','restart'):
        link+=pick(ECHO)
    if R()<.38:
        pre=pick([pick(INTRO),pick(lines)[:rng.randrange(5,19)]+'，',clean_tail(rng,lines,lex)+pick('，。')])+pre
    if R()<.72:
        end+=pick('，，。，；')+pick([pick(REMARK),pick(REST),clean_tail(rng,lines,lex)])
    end+=pick(['。','。','。','','！'])
    s=pre+old+move+link+repl+end
    if R()<.24:
        if R()<.43:
            return pick(CITATIONS)+pick('，：')+s,0,(),'reported'
        return s.rstrip('。！')+'，'+pick(DOUBT+NEG_END)+'。',0,(),'unsettled'
    p=len(pre)
    e=p+len(old)
    q=e+len(move)
    u=q+len(link)
    return s,1+int(bool(move)),(p,e,q,u,u+len(repl)),tag

def contrast(rng,lex,lines):
    pick=rng.choice
    lead,op,a,b,c,tail=frame(rng,lex)
    old=lead+op+a+tail
    new=op+b+tail
    delay=pick(DELAY)
    verb=pick(ACK)
    x=pick(lines)[:rng.randrange(5,26)]
    y=pick(lines)[:rng.randrange(5,26)]
    s=pick([
        old+'，'+delay+'，'+pick(CLAUSE),
        old+'，'+delay+pick(CLAUSE)+'，'+new,
        old+'，'+delay+'，'+pick(['过会儿再','等他到了再','到时候我们再','下一次再','记得接着','先','他们也想','他让我','我还没','不要'])+new,
        x+'，'+delay+'，'+y,
        x+'，'+pick(HARD)+'，'+y,
        x+pick('，。、')+pick(['等一下再','等他','不对劲','当时是','在这个时候','所以说','所以','呃','对不对','不是说','那当然','不是吧','他说','就是','一定要'])+y,
        old+'，'+pick(['不是','别写成','不要写成','而不是','不考虑','没有','不用','别去','别弄成','别说是','从没提过','不是说要'])+new+'。',
        old+'，'+pick(['下一次','上次','要不','今天再','之后','他负责','上回','同时还','昨天','下周我再','另一组','另一个人','他说','等一下再','稍后再','紧接着','我同事'])+new+'。',
        old+'，'+pick(['然后','过一会儿','过了几天','我打算','其实想','你觉得','还没想好','以后再','如果有必要再','不能','不必','不要','等我一下再','计划'])+pick(['换成','改成','改为','转到'])+b,
        old+'，'+pick(['这句话','如果我','要是','你要是','刚才我没有','我才没','你跟我说','你','你刚才','他们','小王当时','他','大家都','这个说法'])+verb+'，'+new,
        pick(CITATIONS)+pick(['“','，','：'])+old+'，'+verb+'，'+new+pick(['，这句话不要改','，只是个例子','，你听见了吗','”','，你还记得吗','。']),
        old+'，'+verb+'，'+new+'，'+pick(DOUBT)+'。',
        old+'。'+pick(['对不对','不对吗','不是吗','怎么会说错了呢','是不是说反了','你觉得这样对吗','你听错了吧','难道你要改成'+b,'是不是'])+'？'+new,
        old+'，'+pick(['不是','等一下','别说了','不行','我再考虑一下','我还没说完','就算说错了','等我一下','你听我说'])+'，'+pick(CLAUSE)+'，'+new,
        old+'，'+pick(['而且','同时','其次','再','下次','要是你','然后','另外还','或者','我还打算'])+new+'，'+pick(REMARK),
        x+pick(['，','。','','，啊，','，不是','呃那个','我就','，你看啊，'])+y,
        x+pick(['。','，',''])+pick(lines),
        x+'，'+pick(lines)+'，'+y,
    ])
    return s,0,(),'hard'


def generate(work,parent):
    terms,index,variants=lexicon(work,parent)
    lex=[x for x,n,p in terms if 2<=len(x)<=5 and n>=4 and p in ('n','vn','l')]
    rng=random.Random(SEED+391)
    data=Samples(work/'round3','revision')
    source=spoken(work)
    for side,n in [('valid',7200),('train',238000)]:
        lines=[s for s in source if (int(h(s)[:5],16)%21==1)==(side=='valid')]
        while len(data.splits[side])<n:
            z=rng.random()
            if z<.15:
                item=wrap(rng,*make(rng,lex),lines,lex)
            elif z<.24:
                item=noise_repair(rng,lex,lines,index,variants)
            elif z<.40:
                item=realistic(rng,lex,lines)
            elif z<.49:
                item=natural_negative(rng,lex,lines)
            elif z<.81:
                item=generate_one(rng,lex,lines)
            else:
                item=contrast(rng,lex,lines)
            data.add(side,*item)
    data.finish()


if __name__=='__main__':
    assert __debug__
    generate(Path(sys.argv[1]),Path(sys.argv[2]))
