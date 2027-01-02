"""Compositional self-repairs. Targets can move an unchanged tail after a corrected value."""
from pathlib import Path
import sys,re,random,itertools
from dataset19 import Samples,SEED,lexicon,backgrounds,h


def split(s):
    return s.split('|')


def words(s):
    return s.split()


NUM=words('一 两 三 四 五 六 七 八 九 十 十一 十二 十三 十五 十六 十八 二十 二十四 三十 三十五 四十 五十 六十 七十 2 3 6 8 12 15 17 25 32 50 70 80 100')
TIME=words('周一 周二 周三 周四 周五 周六 周日 星期三 星期五 星期天 礼拜六 礼拜一 今天 明天 后天 昨天 前天 今早 明早 前晚 昨晚 明晚 今晚 上月 这周 下周 这个月 下个月 后年 去年 来年 春天 秋天 这个周末 下个周末')
HOUR=[a+b for a in words('六 七 八 九 十 十一 十二 一 两 三 四 五 6 7 10 11 12 1 2 5') for b in words('点 点半 点十分 点一刻 点二十 点四十')]
PERIOD=words('上午 中午 凌晨 下午 晚上 早上 傍晚 夜里')
DATE=[a+b+c for a in words('下个月 下月 这个月 五月 十月 十二月 九月') for b in NUM[2:17] for c in ['号','日']]
PLACE=words('大堂 车站 主楼 会议室 大厅 体育场 公园 茶馆 广场 侧门 北门 南门 西门 东门 仓库 办公室 楼上 楼下 天台 餐厅 机场 宿舍 前台 实验室 教室 食堂 厨房 车库 商场 活动室 检票口 入口 出口 阅览室 阳台 书房 隔壁 操场 游泳馆 视频室 学校 沿河路 枫树街 红桥 北站 西站 南站 车棚 新馆 老馆 中心路 宾馆 音乐厅')
PEOPLE=words('家里人 姐姐 弟弟 妹妹 哥哥 大姐 堂哥 大伯 女儿 儿子 妈妈 爸爸 表弟 爷爷 奶奶 阿姨 同事 同桌 客服 组委会 值班员 房东 搭档 教练 队长 馆长 主持人 班长 负责人 司机 师兄 师姐 经理 老师 主任 志愿者 店员 姑姑 舅舅 组长 门卫 领队 实习生 拍摄组 研发部 市场部 班主任 管理员 项目组 设计师 老板 评委 前辈 主编 作者')
PEOPLE.extend([a+b for a in words('小 老') for b in '林刘许孟卢戴钱常乔杜胡唐魏谢余马郑吴赵朱夏蒋邓叶董许曹张罗邹温梁杜李江'])
COLOR=words('黑色 白色 绿色 粉色 蓝色 紫色 橙色 棕色 银色 金色 深灰色 酒红色 米白色 海蓝色 橘红色 淡紫色 咖啡色 黑的 白的 黄色的 绿的 橙的 浅色的 深色的 浅黄 藏蓝 墨绿')
OBJECT=words('水杯 会议记录 毛毯 背包 玻璃杯 钥匙 相册 奖杯 采访稿 台灯 转接头 电脑 文件夹 菜单 平板电脑 门卡 邀请函 报名表 花瓶 书包 显示器 申请表 凳子 桌子 沙发 海报 椅子 画板 手电筒 会员卡 手机 套餐 折叠椅 茶壶 说明书 充电器 读卡器 地图 工作证 耳机 鼠标 支架 口红 日历 闹钟 汽车模型 箱子 皮球 海报 电影票 钟表 图纸 原图 样稿 底稿 副本 讲稿 设计稿')
FOOD=words('红茶 咖啡 果汁 牛奶 冰水 汽水 热水 柠檬茶 奶茶 酸奶 矿泉水 豆浆 绿茶 米饭 豆腐 馒头 炒饭 鸡蛋 面包 饺子 牛排 蛋糕 包子 馄饨 牛肉面 苹果 香蕉 橙子 葡萄 香菜 胡椒粉 醋 芝麻 糖 盐 香油 番茄酱 酱油 葱花 甜椒 辣椒 花生 青菜 黄瓜 洋葱 白糖 冰块 蒜末')
ACTION=words('去散步 回家 取快递 去吃饭 进场 坐地铁 搭公交 出门 吃早饭 坐船 看电影 表演 跑步 练琴 开会 碰面 打球 排练 聊天 录节目 休息 看展览 上课 参观 签到 出发 集合 上台 准备材料 调试设备 唱歌 踢球 做饭 看书 买菜 下楼 去超市 取票 见面 画画 看演出 拍照 看比赛 练字 睡觉 进去 停车 看望朋友 排队 读书')
STYLE=words('清蒸 红烧 水煮 先煎 炒一下 凉拌 油炸 烤熟 切片 切丝 切块 直接煮 小火煮 用大火 清炒')
DIRECTION=words('右转 左转 直走 往左 往右 往上 往下 向北 向南 朝东 往西 往前走 往回走 向上挪 往左移 往右移 往下移 向前一步 后退一步')
LANG=words('英语 汉语 西班牙语 法语 德语 意大利语 韩语 粤语 普通话 日语 俄语 英文 中文')
FORMS=[(words(a),words(b)) for a,b in [
 ('份 张 套','文件 简历 报名表 申请表 海报 邀请函 资料 图纸 菜单 说明书 问卷 名单 票 表格'),
 ('杯 瓶 箱 盒 份','橙汁 牛奶 豆浆 饮料 咖啡 矿泉水 奶茶 酸奶 果汁 绿茶'),
 ('份 盒 袋 包 箱','饼干 面包 水果 苹果 蛋糕 鸡蛋 糖果 坚果 方便面 橘子'),
 ('本','书 词典 杂志 小说 练习册 说明书 课本 画册 手册'),
 ('个','气球 箱子 篮子 杯子 抱枕 本子 馒头 鸡蛋 文件夹 口罩'),
 ('把','椅子 勺子 伞 剪刀 扇子 雨伞 牙刷'),
 ('件','大衣 衬衫 外套 行李 上衣 衣服 礼物'),
 ('位','嘉宾 客人 导游 教师 学生 朋友 观众 同事'),
 ('台','相机 电脑 电视 风扇 空调 显示器 投影仪 设备'),
 ('支','铅笔 毛笔 圆珠笔 钢笔 蜡烛'),
 ('只','猫 小鸟 风筝 盘子 玩具熊 花瓶 杯子')]]

# slots are (left context, action frame, alternatives, compatible trailing material)
def slots(rng,lex):
    pick=rng.choice
    a,b=pick(FORMS)
    unit=pick(a)
    item=pick(b)
    place=pick(PLACE)
    thing=pick(OBJECT)
    person=pick(PEOPLE)
    action=pick(ACTION)
    time=pick(TIME)
    prep=pick(['','给'+person,'再','顺便','给我','帮忙','麻烦','给他们','我想','还要'])
    form=pick(['','这次','今天','咱们','我们','他们','大家','我','她','参观团','小组','公司','班里','我和'+person])
    key=rng.randrange(22)
    if key<3:
        return prep,pick(words('订 准备 带 拿 买 找 预留 做 要 放 留 多拿 一共要 帮我拿')),[n+unit for n in NUM],item
    if key==3:
        return pick(['你到'+place+'以后','你','我们','路口','过了红绿灯','到时候','把'+thing,'从'+place+'出来']),pick(['','直接','先','请','记得']),DIRECTION,pick(['','一点','就行','再停一下'])
    if key<6:
        return form,pick(['','约在','定在','改到','安排在','计划','大概','就是','推到']),pick([DATE,TIME,PERIOD,HOUR,[pick(PERIOD)+p for p in HOUR]]),pick([action,'到'+place,'在'+place+action,'到','开始','再'+action,'结束',''])
    if key==6:
        return form+time,pick(['要去','在','去','到','留在','都去','先到','就在','约在']),PLACE,pick([action,'门口','门口等我','附近','那边','集合','见',''])
    if key==7:
        return pick([person+'的'+thing,'这个'+thing,'那台'+thing,'窗帘','背景','裙子','封面','杯子','这批','墙面']),pick(['用','选','定','要','换成','涂成','挑','买','是']),COLOR,pick(['','','那款','那种'])
    if key==8:
        return prep,pick(words('来点 加 换成 买 拿 要 选 加点 带上 准备 做 点份 喝 吃')),FOOD,''
    if key==9:
        return pick(['这条鱼','今晚的菜','这道菜','这份','鸡肉','土豆','茄子','那块肉']),pick(['','先','还是','直接']),STYLE,''
    if key==10:
        return form,pick(['等','请','留给','让','交给','递给','通知','麻烦','叫','跟','找']),PEOPLE,pick([action,'过来','先去','来拿','回来','看一下',''])
    if key==11:
        return pick(['把'+thing,thing,'这份'+thing,'刚才的'+thing,'我的'+thing]),pick(['交给','送到','送给','拿给','递给','转交给','借给','还给']),PEOPLE,''
    if key==12:
        return form+time,pick(['打算','想','一起','一起去','先','本来要','准备','要','可以','去']),ACTION,''
    if key==13:
        return pick(['我的','这次的','墙上的','这份','他的','他们的','这篇','这段']),pick(['用','翻译成','写成','是','讲','改用']),LANG,pick(['','版本','就好','的'])
    if key==14:
        unit=pick(words('米 公里 分钟 小时 天 个月 年 周 厘米 克 斤 度 趟 圈 次 页 层 站 号 排'))
        return pick(['这个','咱们','我记得','这回','那天','明天','规定','实际','差不多','大约']),pick(['是','有','要','再等','总共','大概','需要','得','一共']),[n+unit for n in NUM],pick(['','左右','就够了'])
    if key==15:
        return prep,pick(['去拿','帮我带','拿上','别忘了带','找一下','顺便把','留下','把','借一下']),OBJECT,pick(['','放这里','拿过来','给'+person,'带回家'])
    if key==16:
        thing=pick(OBJECT)
        return form,pick(['把'+thing+'放','把'+thing+'放到','把'+thing+'收进','把'+thing+'送到','去','到']),PLACE,''
    if key==17:
        return pick(['请把这页','把标题','备注栏','封面','说明','副标题','这里','第二行']),pick(['写成','写','改成','标成','标','填','换成']),rng.sample(lex,4),''
    if key==18:
        return form+time,pick(['要','正在','打算','准备','想去','要去','一起','先']),rng.sample([person+action for person in PEOPLE],5),''
    if key==19:
        return pick(['活动','课程','晚餐','讲座','展览','出行','小组','培训','这趟车','舞会','参观']),pick(['是','在','定在','改到','安排在']),[a+pick(HOUR) for a in TIME],pick(['','开始','结束'])
    if key==20:
        return prep,pick(['用','挑','选','买','拿']),[c+thing for c in COLOR],pick(['','给我','就好'])
    return form,pick(['住在','去','往','停在','在','到']),[n+pick(['号楼','站','楼','层','号门','号窗口']) for n in NUM],pick([action,'','等着'])


CUES=split('不对|不是|错了|不|等下|等等|等一下|停一下|等一等|停停停|不不|哦不|不对不对|重说|说错了|我讲错了|我说错了|我说反了|我又搞错了|我记错了|我刚才说错了|我讲反了|我搞混了|我看岔了|我弄反了|我念错了|我写错了|我嘴瓢了|我口误了|我说早了|我说晚了|我说岔了|搞错了|口误|笔误|我糊涂了|我记混了|说反了|说岔了|我再说一遍|我重新说|我重说|我重来|重来|我改一下|我再改一下|更正一下|我更正一下|纠正一下|我改口|改一下|先等等|算了|还是算了|不行|准确地说|准确点说|确切地说|对不起|抱歉|不好意思|我刚才没看清|更准确点|顺序反了|打住|稍等|记岔了|看错了|换一下|重新来|换一个|哎停|我重新想了想|这个不算|我刚没说清|我算错了|我说得不对')
FILLERS=split('哎|呀|诶|唉|呃|哦|嗯|啊|欸|唔|那个|哎呀|哎哎|这个|那个什么|怎么说呢|对了|呃呃|啊那个|不是那个')
REASON=split('我再看一眼|我刚看了下|我又想了一下|我想起来了|我看错表了|我看的是旧的|刚才眼花了|刚看了消息|我看下手机|我看下日历|我刚才记的是上次的|我又数了一遍|我翻了下记录|我再算算|他们刚通知我|让我想想|让我确认下|我对了一下|我再想想|我想了下|又变了|刚才看反了|我对了一下表|我刚才说快了|刚才那个有问题|刚才说的就算了|我说得不准确|刚才脑子没转过来|人家刚回我了')
GUARD=split('我听他说|你照着念|她的原话是|主持人说|请照抄|原文是|原样记录|把这句话记下来|刚才有人说|我没有说|他说的是|他说过|听到有人喊|我只是在举例|假如他说|你刚才说|书上写着|他说这句|这句台词是|注意我说的原句|这句话很奇怪|你要问他是不是说过')
NEG_END=split('两个都留着|我说过的都记下来|我还没决定|前面那句也留着|我也拿不准|先别改|暂时没定|两种都可以|还得问问|到底哪个比较好|你觉得合适吗|两样都要|我得再想想|其实我还不确定|这两个选项都写上|不要整理|就这么照写|别删前面那句|这句是原话|还是算了吧|两种都备上|你看哪个好|两者都记下|上面是个例子|这句话原样保留|我还没选好|都是他刚才说的|等他们商量好再定')
AMBIG=split('你别弄错了|按他说的|等一下他|我没说错|听说|那时候|我不是说|你是不是说|原来如此|我不知道是不是|确实是|说错了就|不对的话|如果不对|他应该是|不一定|不着急|不然|那就不是|那时候不是|他想说|不算了|说反了也|或者|还是|应该是说|怎么可能是|可能是|本来是|一般来说|会不会是|他表示|你怎么能说|不知道是不是|不是所有的|你猜是|也有可能是|我没讲错|反正不是|先别改|也不是|没搞错|然后|但是|假设是|还有|还是说|并不是|我以为是|也可以是')
REST=split('就这么定|麻烦你了|谢谢啊|记得提醒我|顺便带上钥匙|其他的保持不变|剩下的照旧|到时候我去拿|时间不变|地点不变|其他人还是按原计划|到时候再说|别忘了关窗|别迟到|得提前过去|明天还有事|其他的不用管|车子在外面|我提前过去|我们一起去|别的不用动|其余不动|数量不变|放在桌上就好|尽量快一点|就这样吧|其他不用动|你别忘了|路上注意安全|我这就去|我先收拾一下|我等你电话|事情多着呢|照片我已经发过了|不用等我|地点还是老地方|你来得及就好|先这样|回来的时候告诉我|也别太晚|不赶时间|早点回来')
INTRO=split('对了，|我想起来了，|顺便说一下，|关于这件事，|还有啊，|那个，|这样，|你听我讲，|我跟你说，|要是不下雨的话，|如果有空的话，|要是他来了就|等东西到了，|到时候，|下班以后，|天气好的话，|关于明天的安排，|咱们就|我觉得|还有就是|这边的话，|今天上午，|喂，|按刚才的计划，|活动结束之后，|趁人少，')
ENDS=['。','。','。','','！','']
SWAP=split('是|应该是|得是|其实是|那就|改成|改为|改到|换成|就用|就选|就|应该改成|更正为|准确说是|是说|最后定|最终定|那还是|就定|还是|我要的是|说的是|我说的是|我指的是|我的意思是|我说|应该|最后选|还是用|我想说的是')


def cue(rng,rich=False):
    pick=rng.choice
    separator=pick(['，','，','，','，','。','、',',',' ',''])
    middle=pick(['，','，','，','，','。','、',',',' ',''])
    filler=pick(FILLERS)+pick(['','','','，','，',' ']) if rng.random()<.64 else ''
    m=pick(CUES)
    if rich or rng.random()<.20:
        reason=pick(REASON)
        m=pick([m+'，'+reason,reason+'，'+m,reason+'，不是',m+'，'+pick(CUES)])
    return separator+filler+m+middle


def confuse(rng,x,prior,correct,full):
    pick=rng.choice
    mode=rng.randrange(9)
    if mode<2:
        return pick(GUARD)+pick(['，','：',''])+x
    if mode<4:
        return x.rstrip('！。，。')+'，'+pick(NEG_END)+pick(ENDS)
    if mode==4:
        return pick(['我刚才念的是','我在想','例子是','这句','她说','不要改'])+'“'+x+'”'+pick(['。','，你别忘了。','这句话。'])
    if mode==5:
        return prior+pick(['，','。'])+pick(AMBIG)+pick(['','，'])+correct+pick(ENDS)
    if mode==6:
        return prior+'，'+pick(['不是说','他刚才讲错了才说','如果你说错了','不是要','不对吗','不行的话再','等一下你去','之前一直是','你上次说的是','是我说错了还是他','你以为是'])+correct+pick(['吗？','？','吧？','。'])
    if mode==7:
        return prior+pick(['，然后','，你再','，我还要','，另一个','，晚上','，回来再','。明天我再','，他要','，这次','，等我回来再','，或者','，也可以','，对方希望','，他说','，别忘了','，还要','，剩下的'])+full+pick(ENDS)
    return prior+pick(['，嗯，','，呃，','，哎，','，是，','，也就是','，就是说，','，准确地说就是','，我再强调一下，'])+prior+pick(ENDS)


def make(rng,lex):
    pick=rng.choice
    lead,frame,options,tail=slots(rng,lex)
    a,b,c=rng.sample(list(dict.fromkeys(options)),3)
    initial=pick(INTRO) if rng.random()<.32 else ''
    ending=pick(ENDS)
    extra=pick(['，','，','。'])+pick(REST) if rng.random()<.42 else ''
    prefix=initial+lead
    old=frame+a
    new=frame+b
    mode=rng.choices(['full','value','copyTail','frame','again','late','reverse','contrast','direct','polarity','explain','roles'],
                      weights=[12,17,15,10,6,10,5,4,4,7,5,5])[0]
    moved=''
    glue=cue(rng)
    if mode=='full':
        old=lead+old+tail
        new=lead+new+tail
        prefix=initial
    elif mode=='value':
        prefix+=frame
        old=a+tail
        new=b+tail
    elif mode=='copyTail':
        prefix+=frame
        old=a
        moved=tail
        new=b
    elif mode=='frame':
        old+=tail
        new+=tail
    elif mode=='again':
        other=pick(ACTION)
        old=lead+old+tail
        new=lead+pick([new+tail,other,frame+b+pick(['','吧','就行','就好'])])
        prefix=initial
        glue=cue(rng,True)
    elif mode=='late':
        n=rng.randint(1,2)
        full=rng.random()<.6
        s=frame if full else ''
        if not full:
            prefix+=frame
        old=s+a+tail
        glue=cue(rng)+s+b+tail+pick(['，不行，','，等一下，','，等会儿，','，算了，','，又错了，','，哦不是，','，不不，','，等等，我想好了，','。我又看了下，','，不对，我看清了，','。最后决定，'])
        if n==2 and len(options)>=4:
            d=pick([v for v in options if v not in (a,b,c)] or [a])
            glue+=s+d+tail+pick(['，算了，','，不不，','，改一下，','，也不对，'])
        new=s+c+tail
    elif mode=='reverse':
        a,b=rng.sample(PEOPLE,2)
        f=pick(['找','去接','等','带','去叫','陪','去找','帮','送','问','通知','联系'])
        t=pick(['','去车站','过来','参加活动','去开会','去医院','回家','去楼下','一起走'])
        prefix=initial+pick(['','今天','明天','让','这回让','麻烦','放学后','等会儿','到时候','下午'])
        old=a+f+b+t
        glue=pick(['，哎呀我说反了，','，不是，顺序反了，','。我记颠倒了，','，不对不对，','，我把人搞反了，','，我说反了，应该是','，啊讲反了，','，不，我说错了，是'])
        new=b+f+a+t
    elif mode=='roles':
        a,b=rng.sample(PEOPLE,2)
        one,two=rng.sample(ACTION,2)
        old=a+one+'，'+b+two
        prefix=initial
        glue=pick(['。等下，弄反了，','，我把两个搞反了，','，哦我说错了，','。搞错了，','。更正一下，'])
        new=a+two+'，'+b+one
    elif mode=='contrast':
        prefix=initial+lead
        old=frame+a+tail
        glue=pick(['，不，不是','，呃，不是','，刚才说错了，不是','，等下，我念错了，不是'])+a+pick(['，是','，应该是','，用','，换成'])
        new=frame+b+tail
    elif mode=='polarity':
        z=pick(['加','带','开','拿','买','动','放','收','收拾','关','用','搬','换','留','碰','送','借'])
        obj=pick(FOOD+OBJECT)
        prefix=initial+pick(['','这个','明天','今天','你','他','你们','老师','他们','店里','我说','这份','那份'])
        yes=z+obj
        no=pick(['不用','不要','别','不','先别','不能','暂时别','千万别','先不'])+yes
        old,new=rng.sample([yes,no],2)
        glue=pick(['，我说反了，','，啊不，','，说错了，','。哎不对，','，不对，是','，啊不是，我说的是','，哦不，刚才说反了，'])
    elif mode=='explain':
        old=frame+a+tail
        new=frame+b+tail
        glue=cue(rng,True)
        extra='，'+a+pick(['是昨天的','才是上次的','是之前定的','先别动','留到下回','是明天的','下次再说','是另一件事','先放着','还没到','那是以前的','是备用的','的事先不提'])
    else:
        old+=tail
        new+=tail
        glue=pick(['，改成','，换成','，我改口，','，我改一下，','，重来，','，改为','，更正为','，更正，'])
    if mode not in ('direct','polarity','reverse','contrast','late') and rng.random()<.46:
        glue+=pick(SWAP)
    if mode not in ('direct','polarity','reverse','roles','explain') and not moved and rng.random()<.15:
        new+=pick(['吧','就好','就够了','就行','才对','才是','没错','好了','不用多','就可以'])
    if moved and rng.random()<.26:
        extra=pick(['才对','就行','就好','就够了'])+extra
    z=prefix+old+moved+glue+new+extra+ending
    if rng.random()<.46:
        return confuse(rng,z,prefix+old+moved,new,frame+b+tail),0,(),'preserve'
    p=len(prefix)
    e=p+len(old)
    q=e+len(moved)
    u=q+len(glue)
    v=u+len(new)
    return z,1+int(bool(moved)),(p,e,q,u,v),mode


def fill(work,parent,size=112000):
    terms,index,_=lexicon(work,parent)
    lex=[w for w,n,p in terms if p in ('n','vn') and n>3 and 2<=len(w)<=4]
    source=backgrounds(work)
    rng=random.Random(SEED+54)
    dataset=Samples(work,'revision')
    for stage,n in [('valid',max(3200,size//25)),('train',size)]:
        while len(dataset.splits[stage])<n:
            if rng.random()<.04:
                sentence=rng.choice(source)
                if (int(h(sentence)[:5],16)%25==1)==(stage=='valid'):
                    dataset.add(stage,sentence,0,(),'natural')
            else:
                dataset.add(stage,*make(rng,lex))
    dataset.finish()


if __name__=='__main__':
    assert __debug__
    fill(Path(sys.argv[1]),Path(sys.argv[2]))
