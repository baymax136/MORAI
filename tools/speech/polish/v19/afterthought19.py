"""Learn final alternatives, retained explanations, coordinated swaps and shared arguments."""
import random,sys
from pathlib import Path
from dataset19 import SEED,Samples,lexicon,h
from field19 import load
from spans19 import result
from contrast19 import frame
from variety19 import spoken
from ellipsis19 import (focused,inactive,BASIC,SUPPORT,TAILS,SWAPS,TITLES,SOFT,LITERAL,PAIRS)
from corrections19 import (NUM,PEOPLE,OBJECT,FOOD,PLACE,TIME,PERIOD,HOUR,COLOR,words,split,ACTION,REST)

CUES=split('不|哦不|不|嗯不|啊不|哎不|啊不是|算了|等下|等一下|等一下|等等|不对|不对|我说错了|我讲反了|不是|先等会|哦我口误了|我刚想起来|我改主意了|等会我想起来了|呃不|不合适|不行|刚说的不行|我再想想|换一个|改一下|我重说|等一等|我突然想起来|不好|哎呀|我弄错了|唉算了|不行不行')
LAST=split('最终|最后|最后就|我想了想还是|改为|改成|我打算|还是|我看还是|最后还是|我还是觉得要|还得|那就|就|我决定|最后决定|我想好了|确定|确定是|不过现在|还是就|确定要|只好|那我们就|大家商量好了|决定|不如|咱们还是|最终还是|我们最终决定|那还是|干脆|最好|其实得|其实是|应该|我最后决定|所以咱们|所以|没办法就|那只能|暂时只能|得|打算|我就')
EXPLANATIONS=split('人实在太多了|要下雪了|我得去接孩子|这两天发烧了|现在正在休息|我有点不放心|还有别的事情|那边还在装修|路上还有点事|他等着用|我现在人在外地|天气越来越热了|我们后来没赶上|快下班了|人家已经走了|我找不到钥匙|那个还没修好|刚才没赶上|根本没有人|东西有点贵|不好带回去|有人过敏|教室还没空出来|最近挺累的|东西不够用|那边空调坏了|路上还要耽误一会儿|太吵了|明早我要出差|她还要去别的地方|她现在在上课|衣服还没干|我爸不方便出门|那边还在开会呢|我得去趟医院|我下午请假了|他到不了那么早|那家要排很久|桌子放不下|这个她过敏|要走好远|明早还有别的事呢|有点太热了|路上有点滑|上班时间挪了|明天降温|车没油了|今天有个约|老板出去了|我才看到消息|上次用得太快了|他们换了接头|她跟我说没收到|时间差不多了|路口在修路|他这会儿有客人|有点来不及了|我车还没修好|今天早上临时有事|没地方停|那个时间她有安排|明天也没有时间|我今天走不开|她今天不来|外边下雨呢|还缺点东西|我手里还有不少|东西太多了')
REMINDER=split('那个得先留着|东西我下班再取|这样好一点|这次就别弄错了|后面还有一件事|改天再跟你说|路上小心|一会我再过来|衣服等周末再拿|我现在在门口|我给你留着|下雨了别往外跑|其他的先别动|包还在那儿|刚才忘了说了|今天有点赶|效果还挺好的|旁边就是小区|我们吃完就来|散场了再等一等|明天你也一起来|先这样啊|回来的路上还有事|孩子放学就过来|到时候我来帮忙|看看几点能到')
CORRECT=split('我刚刚重新看了遍|我再算一下|我刚改主意了|我终于找到了|刚刚看了下日历|他跟我说了|我们重新商量了一下|这次记住了|我把家里的也算进来了|我看错上面的数了|我想了下|我记混了|我又算了一遍|后来才看清楚|我找人重新核实了|我确认了一下|我重新看一眼|刚刚接到个通知|我再考虑了一下|我想想啊|他们刚刚回复我了|我才想起来|我忘了我自己|我刚才少看了一个|哎又不行了|这样也不对|我去看了下|哎这也不行|我再看一下|我查一下|我看一下啊')
PLACEVERBS=words('送到 留在 摆在 放到 寄到 带到 还给 送给 拿到 放在 交给 转给 传给 给 派给')
ACTORS=words('帮忙联系 先走 带路 画图 接人 搬桌子 登记 带东西 送货 领读 看门 打扫 一起去 站在前排 帮忙买菜 先试试 看着孩子 收拾东西 介绍流程 后面上 台上讲话 坐这儿 开场 发言 接待')


def generate(rng,lex,lines):
    p,R,sample=rng.choice,rng.random,rng.sample
    start,op,a,b,d,shared=frame(rng,lex)
    actors=sample(TITLES+PEOPLE,3)
    places=sample(PLACE,3)
    objects=sample(OBJECT+FOOD,3)
    actions=sample(ACTORS,3)
    loc=sample(['左边','右边','上面','下面','前面','后面','东面','西侧','北门','南门','右手边','左手边'],2)
    prefix=p(['','等会儿','这次','刚才说','如果有时间就','下班以后','明天','他想','我们','你看','你先','那就','到时候','现在','我先','周日','下午','今天晚上',''])
    cue='，'+p(CUES)+'，'
    if R()<.23:
        cue='。'+cue[1:]
    alt='，'+p(LAST)
    why=p(SUPPORT+EXPLANATIONS)
    tag=p(words('simple carry carry reason reason reason delayed delayed late late chain sequence quantity quantity slot slot subject subject transfer transfer coordinate coordinate argument argument time time modal adject shared left repeated finish return contrast'))
    left=prefix
    old=op+a+shared
    new=op+b+shared
    carry=''
    middle=cue
    if tag in ('reason','delayed','return','late','finish','chain','simple'):
        role=p(('who','where','address','activities','food','item','thing','other','day','when','plan','verb'))
        sig=''
        if role=='who':
            op=p(['请','让','通知','先问问','我找','叫','喊','先让'])
            a,b,d=actors
            shared=actions[0]
            if R()<.63:
                why=a+p(['说来不了','可能没空','身体不舒服','还在忙','脚扭了','还得上班','出去买东西了','忘记了','还没到','有安排','今天要加班'])
        elif role in ('where','address'):
            word=objects[0]
            left+=p([word,'把'+word,'你把'+word,'请把'+word,'麻烦把'+word,''])
            op=p(PLACEVERBS)
            a,b,d=actors if op.endswith('给') else places
            shared=''
            if R()<.38:
                why=a+p(['还没开门','关门了','那边人很多','没有地方放','放不下','那边有事','有人了'])
        elif role=='activities':
            op=p(['去','我们去','先','安排他去','咱们一起'])
            a,b,d=sample(ACTION,3)
            shared=''
        elif role in ('food','thing','item'):
            op=p(['我想要','挑','先拿','看看','还是用','点','带','订','借','送','买','要','来点','得备着','我带','需要','再来一份','去取','拿','多装点'])
            a,b,d=sample(FOOD if role=='food' else OBJECT,3)
            shared=''
        elif role=='verb':
            op=p(['你来','我来','我想请你','麻烦你','先','我自己'])
            a,b,d=sample(words('带 拿 送 买 看 接 洗 取 收 换 找'),3)
            shared=objects[0]
        elif role in ('day','when'):
            op=p(['约在','约','定在','我们','安排','放到','先','我','就'])
            a,b,d=sample(TIME if role=='day' else HOUR,3)
            shared=p(ACTION)
        old=op+a+shared
        new=op+b+shared
        if tag=='simple':
            middle='，'+p(BASIC)+'，'
        elif tag=='chain':
            middle=cue+p(['',op])+d+p(['',shared])+'，'+p(CORRECT)+alt
        else:
            old+=cue[:-1]
            if tag in ('delayed','return','late','finish'):
                old+='，'+p(['',op,op])+d+p([shared,''])+p(['','吧','啊','就好'])
                if tag in ('return','late') or R()<.4:
                    old+='，'+p(CUES)
            if tag=='return':
                new=op+a+shared
            carry='，'+p(['','嗯','','哎','其实','哦','那个',''])+why
            middle=p([alt,alt,alt,'，','，','，','，改','，我还是','，还是','，改成','，那就'])
    elif tag in ('argument','carry','shared','adject','left'):
        t0,t1=sample(TIME+HOUR,2)
        v,w=p(PAIRS)
        verb=p(['去','来','帮忙','陪'+actors[0]+'去','先去','一起去','顺便去','去那边','有时间就去','先',''])
        old=t0+verb
        new=t1+verb
        carry=v+w
        if tag in ('argument','shared'):
            old+=v
            new+=v
            carry=w
        if tag=='adject':
            a,b=sample(COLOR,2)
            left+=p(['用','取','要','买','借','带上','帮我订','别忘了拿'])
            old=a
            new=b
            carry=p(['','的'])+objects[1]
        if tag=='left':
            left+=p(['从','就在','我在','你到','送到','挂在','住在'])+p(PLACE)
            old,new=loc
            carry=p(['','去等','拿给他','下车','进去','放下','坐着','靠边','见面'])
    elif tag in ('coordinate','subject'):
        a,b,d=actors
        v,o=actions[:2]
        if R()<.55:
            a,b=objects[:2]
            v,o=places[:2]
        s=p(['放在','是','用','就','在','让','到','负责','去','交给','送到','来',''])
        if tag=='subject':
            s=p(['负责','来','先去','要','帮忙','来帮忙','今天','去'])
            a,b,d=actors
            old=a+s+v
            new=b+s+v
        else:
            old=a+s+v+'，'+b+s+o
            new=p([b+s+v+'，'+a+s+o,a+s+o+'，'+b+s+v])
            middle=p(['，','。'])+p(SWAPS)+'，'
    elif tag in ('transfer','repeated'):
        a,b=actors[:2]
        start=p(['请你','能不能','记得','你','我想请你','我准备','我在'+places[0],'你在'+places[1],'最好','你给我','我们先','你帮忙'])
        left+=start
        op=p(['接','带','等','请','喊','带上','叫','联系','麻烦','给','给','陪','帮','让','教'])
        v=p(['带','选','做','挑','拿','取','借','修','洗','送','还','领','买'])
        old=op+a
        new=op+b
        if R()<.5:
            old+=v
            new+=v
            carry=objects[1]
    elif tag in ('quantity','time','slot','sequence'):
        size=p(['个','枚','块','勺','只','份','杯','袋','层','本','卷','件','天','箱','张','小时','分钟','天','斤','公斤','公斤重','米长','厘米高','米宽','厘米宽','公分厚','米高','毫米厚','厘米长','米厚','公分长'])
        a,b,d=sample(NUM,3)
        old,new=a+size,b+size
        carry=p(['的',''])+objects[0]
        left+=p(['还要','用','总共','来','帮我拿','帮我订','我想买','准备','借','包起来','放','摞','再来','还差',''])
        if tag=='time':
            old,new,d=sample(HOUR+TIME,3)
            left+=p(PERIOD)
            carry=p(ACTION)
        if tag in ('slot','sequence') or R()<.45:
            middle=cue+d+('' if tag=='time' else size)+p(['','吧'])+'，'+p(CORRECT)+alt
    elif tag=='modal':
        a,b=sample(['以后','之前','之后','以前'],2)
        v,w=p(PAIRS)
        common=p(['他回来','你走','晚上','我到了','结束','离开','上课','吃饭','放学','回家','吃完'])
        old=common+a+'把'+w+v+'了'
        new=common+b+'再'+v
    tail=p(['','吧','了','','','','就好','才对','行了'])
    if R()<.70:
        tail+=p('，，，。')+p(TAILS+REMINDER+REST)
    tail+=p(['','。','。','。','！'])
    if R()<.18:
        left=p(lines)[:rng.randint(5,20)]+'。'+left
    s=left+old+carry+middle+new+tail
    if tag=='contrast' or R()<.16:
        t=p([p(['我听他刚才说的','我只是在念这段','我就把这句引用一下','别改啊','刚才老师说','这是剧本里写的','我是在举例'])+'，'+s,
             s.rstrip('。！')+'，'+p(LITERAL+['我还没想好','先别执行','那是他说的','具体再商量','我说的是他们的原话','只是个例子','谁知道他们哪个对','这是别人的话','就说给你听听','这些都是假设'])+'。'])
        return t,0,(),'indecision'
    i=len(left)
    e=i+len(old)
    q=e+len(carry)
    u=q+len(middle)
    return s,1+int(bool(carry)),(i,e,q,u,u+len(new)),tag


def build(work,parent):
    terms,idx,sounds=lexicon(work,parent)
    lex=[x for x,n,p in terms if 2<=len(x)<=5 and n>=4 and p in ('n','vn','l')]
    rng=random.Random(SEED+8114)
    data=Samples(work/'round5','revision')
    prev=load(work/'round4/text-revision/examples.json')['train']
    reserved={'train':set(),'valid':set()}
    for k in ('','round2','round3','round4'):
        for key,values in load(work/k/'text-revision/registry.json').items():
            reserved[key].update(values)
    source=spoken(work)
    for side,n in [('valid',6900),('train',154000)]:
        lines=[s for s in source if (int(h(s)[:5],16)%21==1)==(side=='valid')]
        other=reserved['train' if side=='valid' else 'valid']
        while len(data.splits[side])<n:
            t=rng.random()
            if side=='train' and t<.24:
                s,mode,at=rng.choice(prev)
                tag='retain'
            elif t<.33:
                s,mode,at,tag=inactive(rng,lex,lines)
            elif t<.43:
                s,mode,at,tag=focused(rng,lex,lines)
            else:
                s,mode,at,tag=generate(rng,lex,lines)
            if h(s) not in other and h(result('revision',s,mode,at)) not in other:
                data.add(side,s,mode,at,tag)
    data.finish()


if __name__=='__main__':
    assert __debug__
    build(Path(sys.argv[1]),Path(sys.argv[2]))
