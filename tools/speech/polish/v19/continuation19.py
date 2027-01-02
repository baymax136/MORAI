"""Train complete-repair pointers on carried attributes, speech attribution and extended changes of mind."""
import sys,random
from pathlib import Path
from field19 import load
from dataset19 import Samples,h,SEED,lexicon
from spans19 import result
from corrections19 import words,split,TIME,HOUR,PERIOD,NUM,FOOD,PLACE,OBJECT,PEOPLE
from afterthought19 import generate,spoken,EXPLANATIONS,REMINDER
from ellipsis19 import inactive,focused

ATTRIBUTE=[
    ('杯 瓶 罐 碗 壶','冷 热 温 凉 冰 常温','咖啡 豆浆 红茶 拿铁 牛奶 巧克力 果汁 柠檬水 茉莉茶 气泡水 米酒 矿泉水 大麦茶 果茶 橙汁 桃汁 椰汁 美式 气泡茶 奶茶'),
    ('份 盒 袋 碗','原味 芝麻味 花生味 奶油味 香草味 草莓味','冰淇淋 酸奶 曲奇 饼干 小蛋糕 夹心酥 面包 布丁 汤圆 甜筒 威化饼'),
    ('盘 碗 份','清淡 麻辣 香辣 微辣 中辣 特辣','米线 鸡丝面 螺蛳粉 水饺 小面 抄手 鱼片 烤肉 烤鱼 兔肉 盖饭 干锅'),
    ('条 对 个 双 件 套 只 把','蓝色 橙色 灰色 深绿色 淡黄色 深红色 紫色 粉色','围巾 运动鞋 雨伞 帽子 背包 袜子 靴子 毛衣 雨衣 外套 睡衣 抱枕 毛巾 气球 椅子'),
    ('件 条 个 只 台 箱','大号 中号 小号 加大号 加小号','收纳盒 快递袋 箱子 背心 口罩 手套 文件袋 衣服 浴巾 水壶 保温杯 枕头'),
    ('杯 份','大杯 中杯 小杯','豆奶 红茶 珍珠奶茶 燕麦拿铁 奶盖 西瓜汁 芒果汁 美式 绿豆汤 牛奶 奶昔')]
ACTORS=PEOPLE+words('管理人员 老板 工作人员 客人 前台 嘉宾 甲 乙 丙 小伙子 姑娘 表妹 小金 老宋 服务员 导演 队长 观众 老师 主任 老师傅 他 她 你 她们 他们 对方 组里的人 他同学')
REPORT=words('说 回答 说的是 讲 聊到 说完又说 提到 强调 说了 觉得 说过 指出 说是 补充 反驳 解释 提醒我 告诉我 认为')
CHANGE=words('不 不是 不对 啊不 哎不 哎不对 哎呀不 嗯不对 哦不 说错了 口误 呃等等 等一下 先等等 等等 我记岔了 我改一下 算了 呃不 换一下 这也不行 我再想想 不对不对')
FINAL=words('我还是要 要 还是 还是要 那就 那还是 就 换成 改为 我选 改成 最后决定用 最终选 最终要 我再换成 我就选 我要 最后还是要 这次就 确定要 最终定 最后 还是用 那就选 算了还是')
QUALIFY=words('其实 只是 就是 仅仅是 我只说 只有 就 指的是')
META=split('我说错了|上面那句不算|我想表达的是|我没说清楚|我没说明白|我讲乱了|我这说得不清楚|没说准确|我弄反了|我再说一遍|我得更正一下|是我没讲明白|我重新说|我重新说一次|我刚才说反了|我刚才讲的有点问题')
ROUTE=words('东口 北口 南口 西口 东门 北门 南门 西门 前门 后门 正门 侧门 左边 右边 东侧 西侧 北侧 南侧')
ORIENTATION=words('平放 斜放 侧着放 竖着放 横着放 贴墙放 反着装 正着放 倒过来放 顺着放 立着摆 叠起来 放在里面 放外面')
TRAIL=split('那边比较方便|路上有车|我在那里等|我在那里等你|回来我再过去|你也走那边|早点来|上次我们去过|到时候见|大家分头走|到时候别忘了|我在那边等你|我们在门口见|大概就这么办|麻烦了|大概就是这样|我已经拿上了')


def compose(prefix,old,carry,cue,new,tail,key):
    i=len(prefix)
    j=i+len(old)
    q=j+len(carry)
    u=q+len(cue)
    return prefix+old+carry+cue+new+tail,1+int(bool(carry)),(i,j,q,u,u+len(new)),key


def continued(rng):
    p,R,sample=rng.choice,rng.random,rng.sample
    comma=p(['，','，','，','。',',','，','。','；'])
    bridge=p(['，','，','，','。','，',','])
    change=p(CHANGE)
    end=p(['。','。','！','。',''])
    intro=p(['','今天','晚上','下周','下班以后','下次','这次','明早','到时候','周末','','明天','等会儿','待会儿','散会以后','中午','如果有空就','有空的话，',''])
    tail=p(['','',bridge+p(TRAIL),bridge+p(REMINDER),'吧','啊','，我记住了'])+end
    t=rng.randrange(14)
    if t<3:
        units,values,objects=map(words,p(ATTRIBUTE))
        n=p(words('一 一 一 一 两 三 四 五 六 七 八'))
        item=p(objects)
        units=words({'围巾':'条','运动鞋':'双','雨伞':'把','帽子':'顶','背包':'个','袜子':'双','靴子':'双','毛衣':'件','雨衣':'件','外套':'件','睡衣':'套','抱枕':'个','毛巾':'条','气球':'个','椅子':'把','收纳盒':'个','快递袋':'个','箱子':'个','背心':'件','口罩':'个','手套':'双','文件袋':'个','衣服':'件','浴巾':'条','水壶':'个','保温杯':'个','枕头':'个'}.get(item,' '.join(units)))
        if '大杯' in values:
            units=['']
        a,b,c=sample(values,3)
        left=intro+p(['我要','给我','我打算买','替我带','麻烦再来','我要买','帮我换','买','拿','要','我来','给他来','我再加','帮我订','来','点','我想要','麻烦拿','再来'])+n+p(units)
        a+=p(['','的',''])
        if R()<.1:
            c=a.removesuffix('的')
        link=comma+change+bridge
        if R()<.6:
            link+=p(['','先','换成','要'])+b+p(['的','的吧','的',''])+bridge+p(['','',p(CHANGE)+bridge])
        link+=p(['',p(FINAL),p(FINAL)])
        return compose(left,a,item,link,c+p(['的','的','']),tail,'descriptor')
    if t<5:
        route=R()<.55
        a,b,c=sample(ROUTE,3)
        verb=p(['进','出来','走','过来','出','进去','绕过去','绕出来','进来','出去','上车','下车'])
        left=intro+p(['我','咱们','我们','你','请你','大家','你们','我想','他先','先','','他','她','他们'])
        rel=p(['从','从','从','往','从'])
        if route:
            return compose(left+rel,a+verb,'',comma+change+bridge+rel+b+verb+bridge+p(['哎','呃','哦','嗯',''])+
                           p(['还是','最终就','等一下还是','算了还是','不对，还是','最后决定','那就','改成']),c+verb,
                           p(['','吧','方便','比较近','更近','快一点','就好','省时间'])+tail,'direction')
        options=sample(HOUR,3)
        def trip(i,dest):
            prep=p(['到','去','去','在'])
            return options[i]+prep+dest+p(['见','集合','碰头','出发','会合','上车']+([''] if prep!='在' else []))
        return compose(left,trip(0,a),'',comma+change+bridge+trip(1,b)+bridge+
                       p(['算了','不对','我看错了','哦不是','嗯，我改主意了','等等','哦我说错了'])+bridge+
                       p(['','还是','就','最终定','最后就','改成']),trip(2,c),tail,'route')
    if t<7:
        a,b=sample(ORIENTATION,2)
        reason=p(['这个比较容易倒','太占地方','外面太窄','这边放不下','怕把地面弄脏','这地方比较小','这里比较容易滑','光线不够','我有点着急','放着不方便','我看要碰到墙','容易受潮','现在不方便','有点挤','我有点担心','磨得太快','容易脏','这里太挤了',p(EXPLANATIONS)])
        if t==6:
            a,b=sample(OBJECT,2)
            op=p(words('试用 借 买 送 用 选 拿 取 带 还 交 找 收 换 放 选用 订 准备'))
            left=p(['','我原来想说','我是说','我本来想说','我刚刚说要','我想让你','我想着','我们一开始说','我原来想','我想说','我本来想'])+intro
            a,b=op+a,op+b
        else:
            left=intro+p(OBJECT)+p(['得','最好','要','需要','给我','帮我',''])
        return compose(left,a,'',comma+change+bridge+reason+p(['','，','，',''])+
                       p(['还是','只好','那就得','得','得','要','就','还得','所以要','必须']),b,tail,'because')
    if t==7:
        a,b=sample(OBJECT,2)
        op=p(words('动 用 拿 搬 装 装上 放 试 带 动 换 修 写 记'))
        negative=p(['先别','别','不用','不要'])
        old=p(['刚才说的','今天说的','那个','那个新的','刚才的','刚才那个','这一批','这几样','这里的'])+p(OBJECT)+negative+op+'了'
        return compose(intro,old,'',comma+change+bridge+p(META)+bridge,p(QUALIFY)+a+negative+op,bridge+b+p(['照常','继续','照样','照旧'])+op+tail,'narrow')
    if t==8:
        a,b,c=sample(ACTORS,3)
        op=p(words('拿东西 跑腿 坐前面 办手续 登记 去开会 去买菜 买饮料 开车 拿饭 做饭 打扫 点菜 准备午饭 预约 订票 联系他们 负责接人 关窗 开门'))
        aux=p(['','去','负责','来','要'])
        return compose(intro,a+aux+op,'',comma+change+bridge+p(['','这次','改成','由']),b+aux+op,bridge+c+p(['先走','帮我拿包','坐后面','看着点','也来','等着就好'])+tail,'actor')
    a,b=sample(ACTORS,2)
    u,v=sample(p([OBJECT,ROUTE,TIME,HOUR,PLACE,FOOD,ORIENTATION,PEOPLE]),2)
    op=p(['','去','拿','买','在','要','定','选','让我','想','是','就','要用','不去','换成','写','应该是','好像是','叫'])
    body=op+u+comma+change+bridge+op+v
    if t<=10:
        start=intro+p(['','昨天','我听','我听见','我记得','我听到','好像','她和','你听','刚才','我印象里',''])+a+p(['','刚','还','之前','刚才','当时',''])+p(REPORT)
        if R()<.53:
            body=op+u+comma+b+p(REPORT)+p(['','，'])+change+bridge+op+v
        s=start+body+tail
        key='reported'
    elif t==11:
        s=intro+p(['','请','根据记录','你帮我','上次是','他说的是','第一步','谁让你','我跟你讲'])+p(['发给','寄到','转给','交给','退款给','请问','抄送给','给','通知','找','帮','让'])+a+comma+change+bridge+b+p(['，还在商量','，还要问一问','，你看清楚了','，还要确认','说的','，不能搞错','，别搞错了','，另一个也得留着'])+tail
        key='recipients'
    elif t==12:
        s=intro+body+bridge+p(['哪个都行','这个也不行','也可以','你要哪一个','你决定','你觉得呢','都可以','你觉得哪个好','还有别的办法','反正我还没想好','都能用','两个都给我留着','也可以的','我再问问','也不确定','我也不知道','我得再确认一下','还是不行','你自己决定','算了不去了','别改'])+tail
        key='unresolved'
    else:
        s=intro+p(['','举个例子','打个比方','他刚才说','她说','我听见了','请记录','原话是','你听他说','如果我说','小朋友说','第一行写','这句是','假如我说','我收到的话是'])+body+bridge+p(['这句别动','是这样说的','一个字都别换','我记得是这么说的','我在读原文','只要照原样留着','那是别人说的','两边都要留','这是对话','这是台词','这就是他讲的'])+end
        key='verbatim'
    return s,0,(),key


def build(work,parent):
    terms,_,_=lexicon(work,parent)
    lex=[s for s,n,t in terms if 2<=len(s)<=5 and n>=4 and t in ('n','vn','l')]
    rng=random.Random(SEED+16606)
    data=Samples(work/'round6','revision')
    past=load(work/'round5/text-revision/examples.json')['train']
    seen=dict(valid=set(),train=set())
    for root in ('','round2','round3','round4','round5'):
        for side,hashes in load(work/root/'text-revision/registry.json').items():
            seen[side].update(hashes)
    lines=spoken(work)
    for side,n in (('valid',7200),('train',151000)):
        pool=[s for s in lines if (int(h(s)[:5],16)%21==1)==(side=='valid')]
        other=seen['train' if side=='valid' else 'valid']
        while len(data.splits[side])<n:
            t=rng.random()
            if side=='train' and t<.31:
                x,m,at=rng.choice(past)
                tag='replay'
            elif t<.37:
                x,m,at,tag=inactive(rng,lex,pool)
            elif t<.43:
                x,m,at,tag=focused(rng,lex,pool)
            elif t<.52:
                x,m,at,tag=generate(rng,lex,pool)
            else:
                x,m,at,tag=continued(rng)
            if h(x) not in other and h(result('revision',x,m,at)) not in other:
                data.add(side,x,m,at,tag)
    data.finish()


if __name__=='__main__':
    assert __debug__
    build(*map(Path,sys.argv[1:3]))
