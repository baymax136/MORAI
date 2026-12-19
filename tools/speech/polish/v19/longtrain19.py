"""Action boundaries after a second decision, with attribution and scope controls.

All new phrases are authored combinations of slots. The five tags locate
the edited value, any noun that moves with it, the intervening commentary
and the final value. Reasons in intervening commentary are kept separately
by the renderer. Older panels are used only to exclude hashes.
"""
from pathlib import Path
import random,re,sys
from dataset19 import SEED,Samples
from spans19 import result
from field19 import save,digest,load,h
from conversetrain19 import withheld,example as spoken,MIXED,RETRACT,INTRO
from prosody19 import bounds

START=('麻烦你','回头咱们','今天麻烦','可以先','我们','你先','我看就','帮我','请','我打算','我想','咱俩','要不先','咱们','我','','','','')
TAIL=('。','。','，后面的还是照常。','，其他人先回去吧。','，我知道怎么走。','，费用我出。','，他一会儿到。',
      '，下回早点。','，别把钥匙弄丢了。','，不用重新排队。','。早点过去。','，顺序别弄乱。','，其他的不动。','，他们坐另一趟车。')
BREAK=('。','，','，','，','，','，','，嗯，','，哦，','，那个，')
CUE=('哦不','等等','算了','不对','不行','哦我记混了','诶不对','哎我说错了','等会儿','啊不对','哦等等','哎不','不不不','我刚说错了','改一下','呃我记错了')
DECIDE=('就','最终','要不还是','还是','最后','那就','那还是','嗯还是','确定','我又想了想，还是','我看就','我看还是','那这次就','我决定','我想了想，改成')
NOT_READY=('先别照做','这段是引用','我指的是另一个人','不过要以现场为准','两套方案都能用','上面那个也保留','说给你听听而已',
           '我也只是听来的','还没跟那边商量','我没说一定要这么改','这话是他讲的','你记得那段对话吧','真的能改吗','不一定会这样',
           '昨天确实是这么说的','这是我的猜测','这是问题不是决定','我想听听你的意见','他又不答应了','我也没定下来')
REASON=('场地还没空出来','那儿没有灯','刚刚开始下小雨','灯泡坏了','那边临时封了','临时要加个会','再晚就没车了',
        '他们晚上有人来','桥上堵得厉害','楼下还在装修','窗口现在没人','找不到钥匙','今天店里歇业','那边不好停车',
        '那样不方便','那儿风有点大','这边不够亮','屋里人太多','门开不了','外头有点晒','天气预报说有大雨',
        '天已经黑了','他们中午才到','主办方另有安排','我们这次人少','今天不加班','早高峰路上不好走','他明天休息')
SCHEDULE='周二 周三 周四 周五 周六 晚上 现在 早上 午休时 上课前 上午 天黑之前 后天 回去的路上 开完会 我们到之前 出门前 今天下班后 早饭前 六点半 后天中午 早上八点一刻 傍晚 过两天 下周 这周日 下个月 明天下午 夜里七点'.split()
WHERE='门厅 阅览区 篮球场 草地 游乐场 西广场 大堂 戏院 过道 新楼门口 小卖部 河对岸 北边停车场 餐厅二楼 足球场 东侧走廊 汽车站 一楼西厅 教学楼 食堂外面 休息室 体育馆 阳台 长廊 小区东门 露天舞台 卖场 入口处 大礼堂 桥头 山顶 体育场 广场边上'.split()
JOB='安排座位 对稿 介绍 核对名单 铺桌布 跟车 放音乐 搬行李 倒水 点菜 负责接待 上台 收表 报数 处理邮件 拿东西 说明规则 分饼干 拿票 打电话 占座 拍视频 售票 带队 准备礼物 做记录'.split()
PALS='小樊 老秦 婷婷 阿胜 老冯 老袁 阿森 小月 师兄 小夏 小周 小何 阿华 小杨 班长 表哥 班主任 车长 我哥 组长 李老师 郑师傅 邻居 老顾 小邵 我姐 小孙 摄影师 经理 老朱'.split()
MATERIAL='水果 书包 外套 钥匙 备用电池 背板 票夹 音响 训练服 表格 文件袋 雨衣 空纸箱 茶叶 海报 订书机 水壶 画板 清单 运动鞋 滑板 排球 礼物 说明书 礼品袋 相片 地图 扇子 抱枕 杯子 节目单 手表'.split()
TITLES='海边的鸟 春日的清晨 新年好 出发吧 山居随笔 夏日长歌 朋友们开饭了 明天见 校园一角 朝阳下散步 记忆里的老街 梦想起飞 天台漫步 走向远方 清风吹过 快来玩 一路向南 春天的约定 城市与我 花开的季节 下午的太阳 小院的夏天 午后小雨 晴空 老时光 橘色的梦 童年趣事 福气满满 快乐星球 星空传说 青山绿水'.split()
SHADES=('青色','橘色','红色','粉色','黑色','卡其色','天蓝色','白色','绿色','紫色','灰色','浅蓝色','深黑色','金色','靛蓝色')
DRINK='抹茶 绿茶 豆奶 柠檬水 蜂蜜茶 冰红茶 茉莉花茶 果茶 可可 茶 酒 果汁 菊花茶 牛奶 荔枝水 杏仁奶 米浆 豆浆 热巧克力 焦糖拿铁 椰奶 牛乳 冰咖啡 鲜奶 大麦茶 酸奶'.split()
GROUPS=('clock','place','agent','ticket','attribute','restore','material','cancel','name','sequence',
        'hours','collapsed','disposal','order','twice','counterfactual')


def draw(rng,side,bank,n=2):
    offset=max(5,len(bank)//4)
    return rng.sample(bank[:-offset] if side=='train' else bank[-offset:],n)


def compose(rng,split):
    p=rng.choice
    task=p(GROUPS)
    if task=='counterfactual':
        return spoken(rng,split)
    head=p(START)
    t0,t1,t2=draw(rng,split,SCHEDULE,3)
    u,v=draw(rng,split,PALS)
    a,b,c=draw(rng,split,WHERE,3)
    i,j,k=draw(rng,split,MATERIAL,3)
    work=p(JOB[:-6] if split=='train' else JOB[-6:])
    why=p(REASON)
    cue=p(BREAK)+p(CUE)
    final=p(DECIDE)
    after=p(TAIL)
    carry=''
    link=cue+'，'+why+'，'+final
    if task=='clock':
        action=p(('去取','去买','去拿','给我带','收','领','找','选','帮忙搬'))
        old=t0+action
        carry=i
        new=t1+action
    elif task=='place':
        act=p(('开会','等人','喝茶','散步','上车','发东西','汇合','吃午饭','见他','吃晚饭','说这件事','聚一下'))
        old=p(('在','到','去'))+a
        new=p(('在','到','去'))+b
        carry=act
        if rng.random()<.40:
            old+=act
            new+=act
            carry=''
    elif task=='agent':
        prior=p(('让','请','麻烦','叫','安排','找',''))
        old=prior+u
        new=p(('让','请','换','找'))+v
        carry=p(('来','过来','去','帮忙','先去',''))+work
        link=cue+'，'+u+p(('还得上课','不在这边','去外地了','嗓子不舒服','明天休假','赶不及','手受伤了','调休','临时有事了'))+'，'
    elif task=='ticket':
        head+=p(('想坐','帮忙选','要','订','留','选','想要'))
        old,new=rng.sample(('靠走道','靠墙','靠窗户','最里面','左手边','最外侧','中间','后排','门边'),2)
        old+='的'
        new+='的'
        carry=p(('座','座位','位子','位置','车票','座椅','椅子','桌子','那张票','那个位置'))
        link=cue+'，'
        after='，'+old+p(('太吵','我坐不惯','不方便放包','有人订走了','留给长辈','我坐着头晕','别动了'))+after
    elif task in ('attribute','restore'):
        if rng.random()<.55:
            head+=p(('来','拿','点','要','带','选','订','买'))+p(('一杯','一壶','两杯','四瓶','三罐','一瓶'))
            old,mid,new=rng.sample(('冰','热','温','凉','常温','冷'),3)
            carry=p(DRINK[:-6] if split=='train' else DRINK[-6:])
            after=p(('，不加糖','，微糖','，分开装','，小杯','，要打包','，带根吸管',''))+after
        else:
            head+=p(('准备一件','带一件','借一件','买一件','留一件','选一件'))
            old,mid,new=draw(rng,split,SHADES,3)
            carry=p(('棉衣','卫衣','背心','衬衫','毛衣','上衣','球衣','外套','雨衣'))
        if task=='restore':
            new=old
        link=cue+'，'+mid+'的'+p(('，','，等会，','。等等，','，不行，'))+final
        after=p(('的','的吧','吧',''))+after
    elif task=='material':
        old=p(('取','带','拿','借','买','准备','用','订'))+i
        new=old[:-len(i)]+j
        link=cue+'，'+old[:-len(i)]+k+'，'+p(CUE)+'，'+why+'，'+final
    elif task=='cancel':
        head=p(('我把','咱们把','让人把','叫他把','把'))+i
        old=p(('放在','存在','寄到','交到','留在','放到','搬到'))+a
        new=p(('带去','送到','搬去','送去','放到','拿去'))+b
        link='，'+p(('你','咱们','他','他们','你们'))+t0+p(('去拿','来取','去领','过来拿','去收','过去取'))+p(BREAK)
        link+=p(('原来那个计划作废','刚才说的取消','前面那个安排作废','刚才那个不算','上面那段不算','我收回刚才那句','那个安排不算了','前面这个计划取消了'))
        link+='，'+p(('我直接','这次直接','我们直接','就直接','我来'))
    elif task=='name':
        w,m,n=draw(rng,split,TITLES,3)
        label=p(('写','印','绣','刻','改','标'))
        head=p(('题目','招牌上','页眉','横幅上面','封面上','末尾','杯子上','海报上','扉页','明信片背后','第一行','中间','开头','卡片上面','结尾的字幕','那一页'))+label
        old=w
        new=n
        link=cue+'，'+p((label,'换成','改为','','改成'))
        if rng.random()<.65:
            link+=m+p(BREAK)+final+label
        after=p(('，下一行留空','，写大一些','，旁边画个笑脸','，上面不用动','，左边空两个字','，右下角加个日期','，末尾留两行','，用黑色',''))+after
    elif task=='sequence':
        prefix=p(('上次我说的','那天提到的','我说一下','我先把','咱们把','你把'))
        head=prefix
        old=u+'和'+v+'的'+p(('任务','出场顺序','分工','演示顺序','比赛时间','工作顺序'))
        old+='，'+u+'先'+work+'，'+v+'再来'
        new=old.split('，')[0]+'，'+v+'先'+work+'，'+u+'再来'
        link=p(BREAK)+p(('哎讲反了','哦我把顺序弄反了','等一等顺序反了','哦我刚才说颠倒了','诶我把他俩说反了','说错了说错了'))+'，'
    elif task=='hours':
        head+=p(('约在','定到','安排到','改到','选在','放在','就'))
        old=t0
        carry=work
        new=t2
        link=cue+'，'+t1+p(BREAK)+p(('等一下','等等','又不对','不行','还是不对'))+'，'+p(('那时候不在','刚才来消息了','刚接到通知','我再看了一下','正好有人上课','部门刚确认了','办公室还没开门',''))+'，'+p(('最后改成','确定是','最后定到','改到','还是改到','那就定在'))
    elif task=='collapsed':
        head=p(('','那个，','我的想法是，','刚才我说，','我想的是，','我刚才说到的就是，'))
        old=p(('讨论','讲讲','说一下','问一下','核对一下','确认一下'))+p(('地址','人数','范围','费用','总数','班次','标准','条件','规定','方案'))
        link=p(('。呃不对。','，我想说的是，','，哦我说错了，我的意思是','，不对，不是说这个，我说的是','。啊不是这个。是','，我指的是，','，哦不，我是说','，啊不对，应该说'))
        new=p(('分组的','表演的','他们的','明天的','后勤的','教师的','我们自己的','来访的'))+p(('流程','细节','安排','人手','人数','座次','具体事项','时间','分工'))
    elif task=='disposal':
        head+=p(('等他','等他们','等大家','咱们','在他','你','等你',''))
        act=p(('喝','拿','领','送','买','取','交','收','洗','带','看','放','贴'))
        old=p(('出门','下课','回来','走','来','开会','睡觉','去学校'))+p(('以前','之前'))+'把'+i+act+p(('了','完','好',''))
        link=cue+'，'
        new=p(('回来','吃饭','开会','下课','走','到','离开'))+p(('之后','以后'))+'再'+act
    elif task=='order':
        head+=p(('上楼','出门','回家','到办公室','上课','下班','晚饭','午休','放学','集合','出发'))
        old=p(('前','之前','以前'))+work
        link=p(BREAK)+p(('我说错了','哎改一下','更正一下','我想了想，还是','记错了','这个顺序不对','我重新说'))+'，'
        new=p(('后','以后','之后'))+p(('再','就','马上',''))+work
    elif task=='twice':
        head+=p(('让','先让','叫','请','准备让','找'))
        old=u
        carry=work
        new=v
        link=cue+'，'+p(('他','她','这人',''))+p(REASON)+'，'+p(('那就换','还是让','最后还是','那请','那就请',''))
    else:
        raise AssertionError(task)
    if rng.random()<.13:
        head=p(INTRO)+head
    if old==new and not carry:
        return head+old+link+new+after,0,(),'equal'
    full,mode,at=bounds((head,old,carry,link,new,after))
    r=rng.random()
    if r<.12:
        return p(MIXED)+full,0,(),'attribution'
    if r<.23:
        return full.rstrip('。！')+'，'+p(NOT_READY)+'。',0,(),'undecided'
    if r<.32:
        return head+old+carry+p(('，我没叫你改成','，请不要换成','，他没说是','，也可以是','。我没说要改为','，不要以为是','，没有改为','，如果换成'))+new+after,0,(),'refused'
    if r<.37:
        return p(('我担心你记错了，','免得他又弄混，','当时她就是这么讲的，','这句的完整意思是，','这个例子是这样的，','我怕你听错了，'))+full,0,(),'reported'
    return full,mode,at,task


def build(work,parent):
    from written19 import tests
    lock=load(work/'lock19.json')['data']
    denied=withheld(work)
    for k in lock['text']:
        if not k.endswith('19'):
            denied.update(h(z[key]) for z in tests(parent,k) for key in ('input','expected'))
    for stage in ('','round2','round3','round4','round5','round6','round7','round8'):
        path=work/stage/'text-revision'
        spec=load(path/'manifest.json')
        assert digest(path/'registry.json')==spec['register']
        for rows in load(path/'registry.json').values():
            denied.update(rows)
    rng=random.Random(SEED+973)
    samples=Samples(work/'round9','revision')
    for split,n in [('valid',5400),('train',92000)]:
        while len(samples.splits[split])<n:
            s,m,at,label=compose(rng,split)
            if h(s) in denied or h(result('revision',s,m,at))in denied:
                continue
            samples.add(split,s,m,at,label)
    path=work/'round9/text-revision'
    assert not (path/'examples.json').exists()
    samples.finish()
    spec=load(path/'manifest.json')
    save(path/'manifest.json',dict(spec,generator=digest(Path(__file__)),seed=SEED+973))


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('Assertions required')
    build(Path(sys.argv[1]),Path(sys.argv[2]))
