"""Construct edits with elided objects, intervening reasons and repeated roles."""
from pathlib import Path
from collections import Counter
import random,sys,re
from dataset19 import SEED,lexicon,h,Samples
from corrections19 import slots,NUM,PEOPLE,OBJECT,FOOD,PLACE,TIME,PERIOD,HOUR,COLOR,words,split,FILLERS,INTRO,REST,ACTION
from variety19 import spoken,natural_negative,wrap,noise_repair,realistic,clean_tail,MULTI
from contrast19 import (ACK,REMARK,REORDER,PERSON,ACT,FINALS,DOUBT,CITATIONS,generate_one,contrast,frame)
from field19 import load

BASIC=split('不对|不对|哦不是|错了错了|啊不|哦说错了|说错了|不好意思说错了|说反了|改一下|呃不是|我讲反了|我说错了|不是|等等|等下|哦等一下|刚记岔了|我再看一下|抱歉我念错了|呃不|哦不对|不|等一下|我改一下|更正一下|我讲错啦|我说反了|我刚说的是另一个|不对不对|哦不|哦错了|不不不|刚才说的是错的|哦我记混了|哎我想起来了|哦不是不是|啊弄错了|哦这样不行')
STEM=split('我想说的其实是|我想说的是|应该是|我是说|我的意思是|应该|正确的是|是|改成|是|改为|得是|就|还是|那就|我要的是|其实是|换成|我改一下|改到|听错了是|我指的是')
ENDINGS=split('才对|才是|才是对的|应该是这样|就行|够了|没有错|才行|就好了|就够了|吧|才对啊')
SUPPORT=split('这件事我有点记不清了|我还以为是今天|人少了|咱们就三个人|那时候他没空|公司那边有事|今天他来不了|我得先去接人|她还有别的安排|天气不好|他怕堵车|我怕来不及|这个人最有经验|我不在家|孩子还要上学|他们下午有课|之前的车开走了|太晚了|活动时间改了|他们昨天临时改了时间|最近装修|下午有个会|那天我值班|等下要下雨|路上可能会堵|票都买好了|钥匙在我这儿|后面还得开会|那边太吵了|原来那家没位置|现在提前了|他们住得远|他明天休息|其他的也没空|东西比较多|有人临时要来')
TAILS=split('时间不变|这个不要再调整了|其他的不用动|就按照之前说的来|尺寸不变|别忘记了|到时候喊我一声|要我去也可以|我开车去接你|等下给你回电话|衣服不用带|他们到时候一起过来|路上注意安全|我自己回去就行|我会传话的|这次让他负责吧|地点不需要改|剩下的我来|你下班了再来|后面还有安排|不用给我打电话|你去等他|先在门口等|别错过|天黑以后别出门|你自己看一下|他们那边我去说|旁边就有卖的|回来再仔细看看|这个已经问过了|别把时间弄错')
PARTICLES=['了','啊','吧','就好','就够了','才对','哦','','']
TITLES=words('刘叔 阿姨 小陶 小杨 组长 阿良 阿哲 小许 刘老师 徐老师 老徐 师傅 主管 经理 主持人 领队 学长 教练 学姐 六婶 方姐 杨老师 小何 小周 小钟 张先生 林同学 前台 同事 妈妈 老师 他 她 你 我')
CLOTH=words('毛衣 帽子 围巾 手套 大衣 西服 衬衣 毛毯 大米 袋子 毛巾 包裹 裙子 书包 运动鞋 拖鞋')
DESCRIPTORS=words('能折叠 打了折 蓝色 昨天到 东边那排 旧 前几天买 昨天要用 他送给我 刚洗好 还没签字 刚换 洗干净 放在家里 放在外边 放在门口 今天要用 他自己弄 湿 红 凉 便宜 贵')
PAIRS=[('学','唱歌'),('学','画画'),('订','车票'),('买','东西'),('拿','行李'),('关','门'),('读','英语'),('学','开车'),
       ('做','手工'),('收','桌子'),('换','床单'),('取','快递'),('带','孩子'),('看','演出'),('吃','晚饭'),('交','材料'),
       ('接','朋友'),('开','会'),('考','试'),('帮','邻居'),('问','老师'),('坐','公交'),('看','医生'),('还','书'),('取','衣服'),
       ('洗','车'),('喝','咖啡'),('找','人'),('送','东西'),('参加','比赛'),('学','跳舞'),('用','胶水'),('拿','话筒'),('修','车')]
SOFT=split('等下再|等一下先|过一会|等车的时候|那以后是不是|万一|我又不是说|你说的没错|那不是|有点不对劲|我可没说错|听别人讲|说错了也没关系|打个比方|不是让你|他在考虑|有时候|这是两个方案|是不是|你如果|可不能|还不如|没说要|别搞错|我没意见|如果不行|他们不是|没听说过|之前也|不对啊你怎么|不好意思打扰一下|等会儿我先|不是不想|后来再|我没想到|要不然')
LITERAL=split('先不要修改|我只是在摘录|一句都别漏|刚才我是故意这么讲的|这两句都要|别把两件事弄混|你自己选吧|还是没想好|要看情况|这两个版本都能用|都行|哪个都无所谓|还得他决定|我不知道哪个准|都还没说定|两个都得去|也没确定|不用管先照录|我想再想想|看看哪个合适|这是举个例子|看下哪种合适|就按原话写|不用帮我做选择|这是两个人说的|这只是转述|别改前面一句|暂时不要当真|我不确定|都不要删')
SWAPS=split('我搞反了|顺序弄反了|我刚才说反了|哦把这俩弄反了|等下搞错了|我又记反了|刚才给弄颠倒了|我刚把这两个说反了|我刚才口误|两个人说反了|不对不对|哦我是说|讲的顺序反了|弄反了|呀我指错了|是我念错了')

def focused(rng,lex,lines):
    pick=rng.choice
    R=rng.random
    lead,op,a,b,c,tail=frame(rng,lex)
    p=lead+op
    e=a
    q=''
    y=b
    after=''
    comma=pick(['，','，','，','，','。','。',',','；'])
    filler=pick(FILLERS)+pick(['','，','']) if R()<.21 else ''
    link=comma+filler+pick(BASIC)+pick(['，','，','，','，','，','','，'])
    if R()<.34:
        link+=pick(STEM)
    tag=pick(words('common common common dimension subject role subjects location place noun noun swap swap scope delayed delayed rank number measure measure multi multi stage stage final final qualify number_pivot repeat partial prefix early after verb detail reason reason reason'))
    who,who2=rng.sample(TITLES,2)
    what,what2=rng.sample(OBJECT+CLOTH,2)
    v,o=pick(PAIRS)
    time,time2=rng.sample(TIME+HOUR,2)
    if tag in ('common','prefix','verb'):
        p=pick(['安排他','你','我','要是有空，就','大家','你看要不就','这次','咱们','我要','我们计划','还要','你们','他安排我','最好'])
        e=time+v
        q=o
        y=time2+v
        if tag=='prefix':
            e=time
            q=v+o
            y=time2
        if tag=='verb':
            p+=time
            e=pick(words('拿 抱 带 搬 收 买 换 选 洗 找 寄 领'))
            y=pick(words('拿 抱 带 搬 收 买 换 选 洗 找 寄 领'))
            q=what
    elif tag=='noun':
        p=pick(['他想要','送给我','帮忙带上','去拿一下','取','找','把','回来时带','请你留下','给我买','你看到','帮我找','给我装上','把刚才'])+pick(DESCRIPTORS)+'的'
        e=what
        y=what2
        if R()<.35:
            q=pick(['放好','拿回来','带上','借给他','带给我','送过去','留下'])
    elif tag in ('location','place'):
        p=pick(['那批货','东西','钥匙','请','我想把'+what,'把'+what,'让'+who,'你们','咱们','先把这个','他们打算'])
        e=pick(['寄去','拿到','放到','放','送去','送到','寄到','带到','递到','去','放在'])+pick(PLACE)
        y=pick(['放到','拿到','送到','送去','带到','去','放在','送去','寄去'])+pick(PLACE)
        if tag=='location':
            same=pick(['去拿','集合','等候','去等','修','取','摆着','那边','里头','那儿','坐','晾','存着','办手续','再说'])
            e+=same
            y+=same
    elif tag in ('subject','role','subjects'):
        p=pick(['如果天气好就','下周','这个周末','明天','你来了以后，','可以的话','换班那天','你先','放学以后','我的意思是','这回','就','后天我想',''])
        if tag=='role':
            p+=pick(['等','麻烦','让','给','先找','喊','问问','叫','接','请','要请'])
            e=who
            y=who2
            q=pick([pick(ACT),'过来','值班','来一趟','帮我一下'])
        elif tag=='subjects':
            x=pick(['跟我去','来接','打电话给','要帮','先去找','现在去接','下班去接','给','去看看','找','叫','请'])
            e=x+who
            y=x+who2
        else:
            pred=pick(['来','负责','来负责','','需要','打算','要去'])+pick(ACT)
            e=who+pred
            y=who2+pred
        after='，'+who+pick(['还没空','等一下再来','要去办别的事','先休息','不在','已经走了','明天休息','得去接'+pick(TITLES)])
    elif tag=='swap':
        p=pick(['分一下工，','这样，','我刚才安排，','听我说，','待会儿','下午',''])
        left,right=rng.sample([('在','到'),('跟','让'),('负责','负责'),('拿','拿'),('到','去'),('用','用')],1)[0]
        h,j=rng.sample(PLACE if left in ('在','到') else ACT if left=='负责' else OBJECT,2)
        sep=pick(['，','','，','，','、'])
        e=who+left+h+sep+who2+right+j
        y=who2+left+h+sep+who+right+j if R()<.5 else who+right+j+sep+who2+left+h
        link=comma+filler+pick(SWAPS+REORDER)+'，'
    elif tag in ('measure','dimension','number_pivot','number'):
        unit=pick(words('杯 碗 斤 套 盒 个 小时 分钟 页 份 包 桶 捆 次 张 辆 瓶 趟 条 公分 毫米 厘米 米 圈 排 套 箱 片 卷 只 度 天 个月 组 站 双 把 本'))
        z1,z2=rng.sample(NUM,2)
        p=pick(['这个','麻烦多买','要','就','得准备','给我拿','昨天我买了','差不多','我想的是','要带','带','总共是','请拿','我大概需要','我量了一下，长度是','宽','厚','高','再等','还有'])
        e=z1+unit
        y=z2+unit
        if tag=='dimension':
            q=pick(['左右','就行','多','多一点','才够','才行','正好','刚好合适','比较合适'])
        elif tag=='measure':
            q=pick(OBJECT+FOOD)
            after=pick(['','才行','才对','就够','吧'])
        elif tag=='number_pivot':
            link=comma+pick(['我刚才提的是原来的','我才发现少算了','我多报了','刚才少念了一位','不好意思没算上我','我忘了还有别人','我忘记还有人没算','漏了几个','多算了','哎报错了','算错了','刚才数错了','我又数了一次','我记成以前的数了','数据报错了','数字不对','我念少了'])+'，'+pick(['应该是','我改一下','是','得是','总共是',''])
    elif tag in ('multi','final','stage','rank'):
        p=lead
        common=op if R()<.76 else ''
        if not common:
            p+=op
        e=common+a+tail
        y=common+b+tail
        link+=common+c+tail+pick(['吧','吧','啊','','',''])+pick(['，','。'])
        link+=pick(['哎不对','又不对','我看一下','不行','我又数了一遍','可能太晚了','我看错了','等等','不对','算了算了','我再想下','哎不是','我又看了看表','都不对','哦抱歉',''])+pick(['，','','，'])
        if tag=='stage':
            link+=pick(['咱们就','还是','改成','就选','最终改成','最终用','我还是要','就用','应该是'])
        elif tag=='rank':
            link+=pick(['表上是','新通知上是','以最后的为准','按原来的','我想好了','刚确认了','照上面的','时间表上是','我决定了','应该改成'])
        else:
            link+=pick(FINALS)
        after=pick(['','就行','，就这么定','，别改了','吧','吧',''])
    elif tag in ('reason','detail','delayed'):
        p=lead
        e=op+a+tail
        y=op+b+tail
        reason=pick(SUPPORT)
        if tag=='delayed':
            e+=link+op+c+tail
        if tag=='detail':
            q='，'+pick(['这个颜色','是那件新的','用的第一种','不是原先那个','刚买的','不是之前那个','你帮我留意下','我刚听说的','我指的是这个版本','这是临时的','他给我看的那个','说的是刚订的','你之前帮我选的那个'])
        else:
            q='，'+reason
        if tag=='reason':
            e+=link.rstrip('，')
            link='，'+pick(['还是','就','我决定','算了','我觉得','那就','我要','那我们就','要不就','决定','改成','换成','最终还是'])
        else:
            link='，'+filler+pick(['啊不','等下','刚说错了','最终','不行','我最后决定','我说错了','还是','我选','还是改成','刚才那个不行','确定','我觉得换一个吧','还是选','看来得','只好','就定','准确来说'])+'，'
    elif tag=='scope':
        p=pick(['如果','要是','假如','等到','等'])+pick(['有空','有时间','他到了','天气允许','还有位置','他愿意','你不忙','他同意','车来了','能赶上'])+pick(['，就','的话，','就','了，','的话咱们就'])
        e=op+a+tail
        y=op+b+tail
        after=pick(['，否则照旧','，如果不行就算了','，不着急','，没空就下次','，要不就别去了',''])
    elif tag=='after':
        p=lead+op
        e=a+tail
        y=b+tail
        after='，'+pick([a+'是前天用的',a+'是另外一个人的',a+'那是前一个',a+'下次再说',a+'不是今天用的',a+'我留着',a+'那份我去找','这不是'+a,'不用'+a,'是'+b+'不是'+a])
    elif tag in ('repeat','early','partial'):
        p=lead
        pred=op or pick(words('订 来 用 找 给 写 拿 说 定在 到 打算 送 让'))
        e=pred+a+tail
        y=pred+b+tail
        if tag=='repeat':
            link=comma+filler+pick(['我说错了','我弄错了','我说岔了','哎不对'])+'，'+pick([a+'是上次的','我刚才把'+a+'和'+b+'弄混了','我刚才说成'+a+'了','我刚念成了'+a,'那个说错了','我说的是另外一个','我念反了','不是'+a])+'，'
        elif tag=='early':
            link=comma+pick(['说错了','刚提到的','原先是','不是这个','不对','刚才有误','我讲错了','是我说错了','哦不'])+pick(['，',''])+pick(['得','应该','还是','就',''])
        else:
            y=b
            e=a
            p+=pred
            q=tail
            after=pick(ENDINGS)
    if R()<.33:
        p=pick([pick(INTRO),pick(lines)[:rng.randrange(6,16)]+pick('，。'),pick(REST)+'，'])+p
    if R()<.76:
        after+=pick('，，，。；')+pick([pick(TAILS+REMARK),clean_tail(rng,lines,lex),pick(REST)])
    after+=pick(['。','。','。','！','',''])
    s=p+e+q+link+y+after
    if R()<.19:
        if R()<.45:
            return pick(CITATIONS)+pick(['，','：','“'])+s,0,(),'reported'
        return s.rstrip('。！')+'，'+pick(LITERAL+DOUBT)+'。',0,(),'not-final'
    i=len(p)
    j=i+len(e)
    k=j+len(q)
    off=k+len(link)
    return s,1+int(bool(q)),(i,j,k,off,off+len(y)),tag


def inactive(rng,lex,lines):
    pick=rng.choice
    a,b=rng.sample(lines,2)
    p,v,c,d,e,q=frame(rng,lex)
    first=p+v+c+q
    second=v+d+q
    short=pick(['那个','然后','不对','不行','不是','呃','啊','等一下','等会儿','我觉得','你要是','前面','刚才','一下子','我要','再说','反正','所以说','就是','其实是','后来'])
    sentence=pick([first+'，'+short+'，'+pick(LITERAL),a+'。'+first+'，'+pick(SOFT)+second,
                   a+pick(['，','，','。'])+short+pick(['','，'])+b,
                   a+'，'+pick(SOFT)+second,first+'，'+pick(SOFT)+'，'+second,
                   first+'，'+pick(['换成','改成','改成了','改到','改为'])+second+pick(['也行','也可以','也不错','有点麻烦','不行吗','要看情况','得问他','那是上次的事了']),
                   first+'，'+short+'，'+second+'，'+pick(LITERAL),
                   a+'，'+a[:rng.randrange(1,len(a))]+'，'+b,a+'，'+a+'，'+b,
                   a+'，'+b[:rng.randrange(2,len(b))]+'，'+b,
                   first+'，'+pick(['不是','而不是','别','我不是','也不是','不应该','不是要'])+second+'，'+pick(TAILS)])
    return sentence,0,(),'unrelated'


def build(work,parent):
    terms,idx,sounds=lexicon(work,parent)
    lex=[x for x,n,p in terms if 2<=len(x)<=5 and n>=4 and p in ('n','vn','l')]
    rng=random.Random(SEED+898)
    data=Samples(work/'round4','revision')
    previous=load(work/'round3/text-revision/registry.json')
    reserved={k:set(v) for k,v in previous.items()}
    source=spoken(work)
    from spans19 import result
    for side,n in [('valid',6100),('train',138000)]:
        lines=[s for s in source if (int(h(s)[:5],16)%21==1)==(side=='valid')]
        other=reserved['train' if side=='valid' else 'valid']
        while len(data.splits[side])<n:
            z=rng.random()
            if z<.57:
                sample=focused(rng,lex,lines)
            elif z<.75:
                sample=inactive(rng,lex,lines)
            elif z<.85:
                sample=generate_one(rng,lex,lines)
            elif z<.91:
                sample=realistic(rng,lex,lines)
            elif z<.945:
                sample=noise_repair(rng,lex,lines,idx,sounds)
            else:
                sample=contrast(rng,lex,lines)
            s,mode,at,_=sample
            if h(s) not in other and h(result('revision',s,mode,at)) not in other:
                data.add(side,*sample)
    data.finish()


if __name__=='__main__':
    assert __debug__
    build(Path(sys.argv[1]),Path(sys.argv[2]))
