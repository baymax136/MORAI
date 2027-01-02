"""Counterfactual spoken repair examples. No ASR drafts or held-out text in training.

The raw material is authored grammar and older, synthetic training-only
pairs. Every positive uses a contiguous repair with a five-boundary label.
Negatives vary who said the words, whether the decision is final, and
whether the second item is an alternative or a prohibition.
"""
from pathlib import Path
import random,re,sys
from field19 import save,digest,load,h,data
from dataset19 import Samples,SEED
from spans19 import result
from prosody19 import bounds,jitter

INTRO=('对了，','按我的理解，','就我自己来说，','然后咱这样啊，','还有哈，','要说这个的话，','说到这儿，',
       '行，','就，就比方说，','嗯，','就是说，','你看啊，','我是这么想的，','刚刚讲到哪了，',
       '哦，','我补充一下，','这个呢，','好，那，','我当时记得，','那我看啊，','然后呢，','','','','')
END=('，就说到这儿。','，其他的晚点再谈。','。','。','。','，你也知道。','，反正大概是这样。','，先往下听吧。',
     '，然后我们再说下一项。','，好吧。','，你记一下啊。','，我记得是这样的。','，剩下的还是照常。','，那会儿人挺多的。',
     '，大家别忘了。','，其他部门不用跟着调整。','，这是我想表达的。','，你看后面会怎么样呢？')
STRONG=('，哦不对，是','，啊不对，应该是','，诶我说反了，是','。不对，不对，','，等会，讲错了，',
        '，哦，不，','，我说岔了，','。嗯不对，','，不是不是，是','，啊不，我想说','，我是说，','，呃，改成',
        '，哎，我记混了，','，哦，应该是','，等会儿我重新说，','，不不不，我说的是','，我说错了，是')
INTERRUPT=('，哦不，','，哎不，','，嗯不，','，啊不','，呃，不，','，诶不对，','，哦，不是，','，嗯，不是不是，',
           '，不是，是','，那个，不，','，哦不对，','，不，','，啊，不对，','，呃不是，','，不是，')
RETRACT=('。我随便打个比方。','。我只是举例。','，这只是建议。','，但还要商量。','，都不是我想说的。','，这句也撤回。',
         '，或者还是原来那个。','，也不一定啊。','，这两个都可能。','，这两种说法都留下。','，这是我拿不准的。','，后面也说反了。',
         '，也只是猜的。','，大家还没表态。','，你看可以吗？','，谁说得准呢？','，两个说法都写进去。','，这段原话都要。')
MIXED=('他当时跟我讲，','听同学说，','上一位说，','刚才有人提醒我，','我收到的留言是，','小贺一直说，','老师在课堂上说，',
       '我爸当年常说，','这个例句是，','今年的台词是，','我再读一遍原文，','我听见他念，','这是对方转过来的信息，')
CARDINAL=('一','两','三','四','五','六','七','八','九','十','十一','十二','十四','十七','十九','二十','二十五','三十','四十','五十',
          '八十','一百','一百二十','一百五十','两百','三百','四百','五百','一千','两千','两千五','三千')
MONTHS='一 二 三 四 五 六 七 八 九 十 十一 十二'.split()
TOPICS='折扣 停车位 加班 进度 分工 绩效 招聘 报销 出勤 地点 费用 采购 伙食 服装 时长 路况 里程 流程 资格 排练 清单 需求 尺寸 单价 门槛 排班 主持 后勤 范围 细节 数据 名称 分组 栏目 来源 品牌 论文 场景 版面 考勤 天气 参数 周期 说明 产地'.split()
ITEMS='展架 帆布袋 奖状 纪念卡 材料 地图 桌子 杂志 蛋糕 纸箱 铅笔 键盘 护目镜 小风扇 投影仪 体温计 鼠标 铜牌 盖章 席位 罐子 花盆 吊牌 汽水 手提包 围巾 粉笔 明信片 桌牌 鲜奶 小熊 木牌 球拍 羽毛球 坐垫 垃圾桶 插座 耳机 小推车'.split()
PEOPLE='街道 居委会 门店 同学 乐队 小组 代表队 各个展位 听众 高年级 部门 车队 后勤组 供应商 调研组 科研室 组委会 公司 企业 实验室 新区 班级 粉丝 工作室 社区 校区 外地来宾 邻居 小区 主办方 办公室 维修队 学员 工厂 物业 客户'.split()
PLACES='活动室 门厅 前台 走廊 天台 后门 餐厅 地库 学校门口 场馆外 大巴车上 会议室 工位旁边 小院里 过道 食堂 北边的路口 卫生间 体育馆 入口 商场 咖啡馆 二楼大厅 东边 小公园 门店 橱窗 亭子里 西侧'.split()
SYSTEMS='星河 远山 飞云 轻舟 飞鸟 月亮 小溪 原点 一叶 红杉 晨光 佳音 白帆 清风 小树 山林 暖阳 青山 良友 月光 流光 竹叶 北极星 小河 小天鹅 星空 新桥 蓝图 麦田'.split()
VERBS='讨论 概括 复核 整理 摆放 搬运 收集 处理 准备 接受 统计 登记 解答 保证 了解 预测 负责 完成 管理 控制 判断 改进 估计 安排 介绍 决定 表达 筛选 解决 选择 识别 核对 确认 调整 分析 记录 更新 编写 维护 解释 落实 评估 改善 衡量 计算'.split()
TERMS='费用项目 近期计划 反馈信息 公共空间 下周的工作 检查报告 对接时间 订单数量 这件事情 这些问题 车间的排期 部门的任务 开销的上限 演出地点 这两个数字 报名时间 接下来的流程 各地的需求 他的情况 大家的想法 下半年的方向 这块工作 设备状态 届时的客流'.split()


def pair(rng,side,bank):
    # Lexical pairs in new validation templates never appear in new train
    # templates in the same slot. There may be shared generic words.
    values=bank[-7:] if side=='valid' else bank[:-7]
    return rng.sample(values,2)


def example(rng,side):
    p=rng.choice
    middle=p(('','，','，','。','，呃，','，哦，'))
    intro=p(INTRO)
    end=p(END)
    strong=p(STRONG)
    cue=p(INTERRUPT)
    def repair(tag,start,old,tail,link,new,stop):
        before=intro+start
        after=stop+end
        a=before+old+tail
        full=a+link+new+after
        label=rng.random()
        if label<.12:
            return p(MIXED)+full,0,(),'reported'
        if label<.23:
            return a+link+new+p(RETRACT),0,(),'unresolved'
        if label<.30:
            return a+p(('，不是','，并不是','，别换成','，没有说要改为','，不要改成','，不是说要','，不代表是','，没让你改成'))+new+after,0,(),'denial'
        if label<.37:
            return a+p(('，而且另一组是','，前年的才是','，我朋友想的是','，他刚刚讲的是','，其他地方需要','，隔壁班说的是'))+new+after,0,(),'distinct'
        return (*bounds((before,old,tail,link,new,after)),tag)
    cat=rng.randrange(15)
    a,b=rng.sample(CARDINAL,2)
    item,other=pair(rng,side,ITEMS)
    team,team2=pair(rng,side,PEOPLE)
    topic,topic2=pair(rng,side,TOPICS)
    place,other_place=pair(rng,side,PLACES)
    task,task2=pair(rng,side,TERMS)
    v,u=pair(rng,side,VERBS)
    if cat==0:
        order=p(('去年 今年 明年 前年 后年','昨天 今天 明天 后天 前天','上个月 这个月 下个月','这周 上周 下周','上个季度 这个季度 下个季度','昨晚 今晚 明晚','上午 下午 晚上 中午','大前天 这两天 上周末 下周末'))
        x,y=rng.sample(order.split(),2)
        return repair('time',p(('因为','我们','当时是','然后，','反正','我想应该是','基本上是','我说的是','就是','你看')),x,
                      p(('要去'+place,'刚好在'+v+task,'已经'+v+'了','确实比较忙','比较合适','他们有事儿','确实要开会','那会儿放假了','比预计的多','事情特别多','他那边才'+v+'的'))+p(('嘛','呢','啊','的','哈','')),middle+strong.lstrip('，。') if middle else strong,y,'')
    if cat==1:
        left=p(('你','您','大家','你们','你平时','我们一般'))+p(('有没有','是否','会不会','能不能','想不想','之前有没有'))+v
        extra=p(('类似的','比如那个','这种','相关的','差不多的','或者','这类','过去的','比较新的','原来那个'))
        tail=left+task2+'？'
        start=p(('还有一个问题，','我想问一下，','那请问一下啊，','就是说，','顺便我想问问，','请回答，'))
        restart=p(('不是','不是不是','不不不是','呃，不是','哦不，','不对，'))+extra+p(('，我是问，','就是','，应该是，','，我重新问，'))
        val=start+left+extra+restart+tail
        if rng.random()<.37:
            return p(('老师说，','我问的两个问题是，','我按原文念，','我复述一下，'))+val,0,(),'quotation'
        return (*bounds((start,left+extra,'',restart,left+task2,'？')),'question')
    if cat==2:
        prefix=p(('没法','不能','没能','不会','无法','不太会','不懂得','很难','不可以','不愿意'))
        old=prefix+v
        link=p(('，呃，不是','，哦，不是','，不是说','，我刚才说错了，不是'))+old+p(('，是','，而是','嘛？是','啊，是','，应该是'))
        start=p(('那作为'+team+'的负责人，','他们要是连这个都','我觉得'+team+'是','如果'+team+'都','这样下去就','我之前就','我们这边是'))
        return repair('sharedNegation',start,old,'',link,prefix+u,task)
    if cat==3:
        x,y=pair(rng,side,SYSTEMS)
        if rng.random()<.55:
            x=''.join(rng.choices('ABCDFGHKLMNOPQRSTUVWXY',k=rng.randint(2,5)))
        det=p(('这个','那个','这款','那款','这台','这套','这个叫'))
        k=p(('手机','机器','牌子','产品','型号','系列','版本','软件','东西','设备',''))
        return repair('sameHead',p(('我现在用的','我们买了','我测试的是','我看的','我刚好拿的','咱们去看','他拿来的','我用过的','我说的')),
                      det+x+k,'',cue,det+y+k,p(('，外形确实不错','，他这个设计还比较有意思','，反应有点慢','，总是出问题','，它的速度还可以','，按钮在上面','，咱们先来看看','有一个特别方便的功能')))
    if cat==4:
        amount=p(('万','块','万块','块钱','万块钱','元','万元'))
        a,b=rng.sample(CARDINAL[:20],2)
        about=p(('左右','左右吧','上下','出头','多',''))
        stem=p(('在','大概是','估计是','差不多是','有','得有','算下来是',''))
        left=p(('上个月的','原来一个月的','他们家去年的','上个学期的','第一轮的','最早的','之前的','那个部门的'))
        next0=p(('，然后这次是','。那另外一个是','。其他的人是','，这边现在是','，去年同期的数字是'))
        return repair('amount',left+p(('费用','经费','成本','开销','总价','定价','支出','预算','数额'))+p(('，嗯，就是','，那个','，大概','，','是')),
                     stem+a+amount+about,'',p((strong,cue,'。哦，不是，','。不对，应该是','，等一下，应该是')),
                     stem+b+amount+about,next0+p(CARDINAL)+amount)
    if cat==5:
        unit=p(('个人','位','把','门','套','张','份','辆','个','箱','组','轮','对','盘','面','台','件','次','间'))
        split=p((', 呃，','嗯','呃','，呃，','，哦不，','，哎，'))
        return repair('fragment',team+p(('安排','发','再准备','需要','大概要','要','申请','分到','一共要')),'一'+unit[:1],'',split,'两'+unit,
                      p(('，一个'+v+'一个'+u,'，一'+unit+'在'+place+'一'+unit+'在'+other_place,'，两边各一'+unit,'，每边各一个','，分别给'+team+'和'+team2)))
    if cat==6:
        axis=p(('个人','天','个','元','家','年','次','小时','名','天','个月','份','分钟','页','米','分'))
        tail=p(('是不是？','是吧？','对吗？','对吧？','是吗？','对不对？'))
        value=a+axis
        verify=b+axis
        x=intro+team+p(('有','需要','只剩下','报了','要','总共是','是'))+value
        y=p(('，哦，','哦，','，哎，','，呃，不，','，哦不，'))
        if rng.random()<.47:
            return x+p(('还是','或者是','，另一个是','，不是','，而不是','，或者也可能是'))+verify+tail+end,0,(),'alternatives'
        return (*bounds((x[:-len(value)],value,'',y,verify,tail+p(('大家再核实一下。','这就差不多了。','那还剩多少啊？','','嗯。')))),'estimate')
    if cat==7:
        x,y=pair(rng,side,SYSTEMS)
        word=p(('也可以','应该行','比较合适','这个没问题','这个还可以','应该可以','挺好的','也不错','都行'))
        return repair('repeatTail',p(('我想','我看','选','那个','我觉得','要不就','')),x+word,'',p((strong,cue,'，不','，哦不，')),y+word,p(('啊，','，','哈，','。'))+y+p(('这一款不错','这种风格','这样的感觉','这个系列','最合适','我特别喜欢')))
    if cat==8:
        m1,m2,m3=sorted(rng.sample(range(12),3))
        x,y,z=MONTHS[m1],MONTHS[m2],MONTHS[m3]
        join=p(('到','月至','月到','至'))
        value=x+join+y+'月'
        answer=x+join+z+'月'
        link=p(('，下一个，呃，'+x,'，哦，'+x,'，嗯，应该是'+x,'，好，那接下来是，'+x,'，呃'))+p(('，不对，','，哦不是','，不是，','，那个不是，是'))
        return repair('interval',p(('统计的是','对应的是','我们看一下，','刚才说的是','一个周期是','还有就是')),value,'',link,answer,
                      '，'+answer+p(('份','哈',''))+'，'+p(('正式开始','还得另算','都要参加','一起'+v+task)))
    if cat==9:
        affect=p(('不','没有','不是很','也不','并不','还是不','也没那么','都不太','可能不'))
        old,new=rng.choice([('慢','快'),('低','高'),('难','容易'),('贵','便宜'),('小','大'),('复杂','简单'),('多','少'),('好','坏'),('对','错'),('远','近'),('安静','吵'),('清楚','模糊')])
        if rng.random()<.5:
            old,new=new,old
        return repair('polarity',team+p(('那个','这块','的','从前的','现在的'))+topic+p(('嘛，','，我感觉','，看起来','')),
                      affect+old,'',p((strong,cue,'，啊不','，呃不','，哎不，','，应该说是')),affect+new,'，所以说还是得'+v+task)
    if cat==10:
        lead=p(('我说的是','说的就是','具体来说是','我想说的是','其实是','实际上我指的是','我指的是','我讲的是','我的意思是'))
        link=p(('，不不不，','，我刚才说错了，','，呃不是，','，不对，','，我弄错了，'))+lead
        return repair('referent',p(('我们先谈','关于','我得强调一下','要区分这个','他的意思就是','就是说','')),
                      topic,'',link,topic2,p(('，'+topic2+'这一块','，'+topic2+'的情况','，就是'+topic2,'的细节','的事')))
    if cat==11:
        subject=p(('如果','只有','还有','假如','前提是','还要看','或者就是'))+p(('你们的','我的','对方的','他们的','我们的','这边的'))
        owner=p(('主管','组长','代表','成员','助理','负责人','朋友','经理','亲属','联系人','合伙人','队员','同事','同学','领导','邻居','室友'))
        v,u=rng.sample(('请假','签字','去外地','上班','生病','到场','答应','回家','出发','放假','登记','退休','入职','调岗','参赛','出差','辞职'),2)
        verb=p(('才行','得再签一次字','才有机会','才能够'+u+task,'才会有这样的要求','才能答应','才会同意'))
        link=p(('，哦不是','，哎不对，','，我说错了，','，呃不是，是'))+p(('','那',''))+owner[:rng.randrange(1,len(owner)+1)]
        return repair('condition',subject,owner+v+'了','',link,owner+u+'了','，'+verb)
    if cat==12:
        subject=p(('每个','有的','我们','一部分','我们的','有些','比如说','其他'))
        return repair('scope',p(('我知道','我好像见过','我觉得','我发现','刚才说','就是说','然后像')),
                      subject+team,'',p(('，那个，呃不是，','，不是不是，','，哦不，说错了，','。我记错了，是','，这个范围太大了，是')),
                      team+'里的'+p(('一部分','有些','不少','几个'))+p(('人','朋友','同学','员工','工作人员','领导','后勤人员','志愿者')),p(('都很重视'+task,'开始'+v+task,'得'+v+task,'需要'+v+task,'这块是个问题')))
    if cat==13:
        stem=p(('一共','需要','过来','留','凑','安排','可以安排','最后就','可以有','总共是'))
        return repair('unit',team+stem,a+'个人','',p((cue,strong)),b+'个人','，'+team2+'还是照常')
    return repair('label',team+p(('要讨论的就是','开会要说的就是','有个问题是','说的是')),topic,'',
                  p(('，不是，应该是','，哦，说错了，不是'+topic+'，是','，不是'+topic+'，而是','，准确地讲是')),
                  topic2,'，'+topic2+'是要重点分析的')

def withheld(work):
    # Use only hashes for membership checks. No test decoding, examples or
    # alternate hypotheses are consulted in the templates or model inputs.
    from written19 import authored
    from additional19 import PANELS
    from reach19 import cases
    book=load(work/'lock19.json')['data']
    keys=set()
    for tag in [*book['audio'],*book['synthetic'],*PANELS,'turnreserve19']:
        for r in data(work,tag):
            keys.update(h(r[k])for k in ('expected','original')if k in r)
    for tag in [*book['text'],'renew19']:
        if tag in ('reach19','ordercheck19'):
            for z in cases(tag=='ordercheck19'):
                keys.update(h(c+z[k])for k in ('draft','target')for c in ('',z['context']))
        else:
            # The earlier verification registries already protect archived
            # prompts. Supply those hashes separately at audit time.
            if tag.endswith('19'):
                keys.update(h(z[k]) for z in authored(tag) for k in ('input','expected'))
    return keys


def generate(work,parent):
    from written19 import tests
    protected=withheld(work)
    seen={'train':set(),'valid':set()}
    old=load(work/'lock19.json')['data']
    for k in old['text']:
        if not k.endswith('19'):
            protected.update(h(z[key]) for z in tests(parent,k) for key in ('input','expected'))
    inputs=[]
    for stage in ('','round2','round3','round4','round5','round6','round7'):
        path=work/stage/'text-revision'
        meta=load(path/'manifest.json')
        assert digest(path/'registry.json')==meta['register']
        assert digest(path/'examples.json')==meta['sha']
        for split,rows in load(path/'registry.json').items():
            seen[split].update(rows)
        if stage in ('round4','round5','round7'):
            inputs.append(load(path/'examples.json'))
    rng=random.Random(SEED+891)
    sample=Samples(work/'round8','revision')
    for side,n in [('valid',6500),('train',106000)]:
        block=seen['train' if side=='valid' else 'valid']|protected
        while len(sample.splits[side])<n:
            if rng.random()<.50:
                val,mode,at,cat=example(rng,side)
            else:
                val,mode,at=rng.choice(rng.choice(inputs)[side])
                if rng.random()<.24:
                    val,mode,at,_=jitter(rng,(val,mode,at))
                cat='oldEdit' if mode else 'oldKeep'
            if h(val) in block or h(result('revision',val,mode,at)) in block:
                continue
            sample.add(side,val,mode,at,cat)
    path=work/'round8/text-revision'
    assert not (path/'manifest.json').exists()
    sample.finish()
    manifest=load(path/'manifest.json')
    save(path/'manifest.json',dict(manifest,generator=digest(Path(__file__)),generatorSeed=SEED+891))


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('Assertions required')
    generate(Path(sys.argv[1]),Path(sys.argv[2]))
