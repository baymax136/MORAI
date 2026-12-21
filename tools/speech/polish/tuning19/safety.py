"""Independent combinations of fragile statements, reversible restarts and quotations."""
from pathlib import Path
import itertools
import argparse
import sys

HERE=Path(__file__).resolve().parent
sys.path.extend([str(HERE.parent/'v19'),str(HERE.parent/'release19')])
from field19 import save,fingerprint,digest,letters

SENTENCES=(
    '展览定在星期四，呃，是星期五',
    '我打算先，我打算先整理一遍',
    '先取三份餐盒，不对，取四份餐盒',
    '我给你开门，哎，应该是你给我开门',
    '托盘里估计有十四枚铜章，不对，准确是十六枚',
    '我需要一箱，嗯，一袋水果',
    '你们是需要，是不是需要继续讨论方案',
    '我把封面放在靠上，嗯，放在靠下的抽屉里',
    '他们这原，他们这个大楼什么时候可以使用',
    '跟我们跟我说一说，我们怎么过去',
    '我们不是，我们就是要弄清事情的原因',
    '我想买两箱酸奶和三瓶蜜，酸奶改成四箱',
    '他记得是东门，不对，南门，我核对过门票，是北门',
    '生产过程中，呃，生产结束后，通知送货',
    '我们这边，我这边明白了',
    '第一队买票，第二队买水，第一队改买纪念章',
    '周四晚上六点上课，时间改成七点',
    '我买三张四寸照片，尺寸改为五寸',
    '帮我拿五个，不是五个，七个',
    '你把书递给我，哦说反了，我把书递给你',
    '待会儿我，待会儿我就回家了',
)
REPORTS=('你','您','小罗','老高','爸爸','奶奶','客户','经理','组长','老师','录音里','她','同学','我朋友','主持人','舅舅')
PRESERVE=('原样保留','不要替我整理','保留错的那部分','语气词也照念','这句话是排练用的','只是举个例子','前面后面都要记',
          '前一个也算数','我想再确认一下','先不要执行','他们是两个角色','不用纠正口误','千万别动','这是他的台词','最后还要看情况',
          '先按字面记下来','等对方答复','这还是个假设','还没定下来','等我们商量后再定','先不要改','两个方案都要',
          '要是他同意的话','要读两遍','这是别人说的','两人各说了一次','我还没决定','不一定是这样','这算是个猜测','别省那个停顿')
SENSITIVE=('付款密码要重新设置','这个是合同原文','这是我的证词','开药前需要核对','现在是紧急情况','这是处罚的依据','务必按录音核对',
           '这是原始凭证','有过敏风险','这是医院的处方','接下来是银行的账号','这是操作指令','试题要按原文记录')
ATTRIBUTION=('先说','还说','亲口说','刚刚说','当时说','昨天讲','又说','反复说','原来讲','曾经说')
HINTS=('请保留后面这个简称','第二个是另一个东西','我的本意是对比两个叫法','现在换话题','不要把两种写法统一',
       '两个都是正规名称','这两个词我有意分开写','不是同一台','名字不要动','别扩写','这次要用短称','上面是旧型号',
       '下面的字不要动','我说的是另一种','后面是同事说的','后一句在讲另一个话题','这只是个谐音','原句不要变','下面是原文',
       '原样保留','告诉你有两个不同的人','分开来记','下面是我给它起的外号','不要补全这个词')
PAIRS=(('我买了迷你空气净化器','迷你器一直没开'),('昨天试过长焦数码摄像机','长焦机的供电线在桌上'),
       ('你能找到移动信号放大器吗','移动器我一直没找到'),('我借了电子延时计时器','电子器的显示屏好像有问题'),
       ('这是一台卧室空气加湿器','卧室器一直没有打开'),('我们安装了三维图像采集设备','三维图像备有新的电池吗'),
       ('我们拍了夜间候鸟迁徙','候鸟迁洗这几个字放在上面'),('今天去郊区看了一座旧粮仓','旧良仓就挨着花店'),
       ('故事已经写完了','故是能否换个位置'),('外面有一座博物馆','博务馆原来在对面'))
NATURAL=(
    '需要拿十二袋，不是二袋，四袋。',
    '想拿十五卷，不是五卷，三卷。',
    '明天上午十点开会，时间改为十五点。',
    '上午六点到八点集合，时间改成七点。',
    '我本来想约四点开会，时间改成五点。',
    '上午七点开会，时间改成八点，时间不变。',
    '让她拿四张五寸照片，尺寸改成六寸。',
    '我想买六张四寸相片，大小改成五寸，规格不改。',
    '他想定在周三三点开会，时间改成四点。',
    '等会儿我，等会儿我就再重复一遍。',
    '你先把文件发给我，哎反了，等我想想，先别发。',
    '其实是你把图发给我，谁说反了，我把图发给你。',
    '两桌都要，五点放水果，呃，六点放蔬菜。',
    '你要一袋，呃，一袋装不完。',
    '我先买一箱，嗯，一袋放进车里就行。',
    '大家下个月，嗯，下下个月都可以去。',
    '今天是星期四，呃，星期五还要上课。',
    '车票是周三，呃，周四的也行。',
    '今天的时间是下午，啊，上午的话也可以。',
    '我说的是四点，不对吗，谁说五点？',
    '你周五回了家，呃，周六我才过来。',
    '等你，等你再等你，歌名就是这样。',
    '你要买一套，一套不行的话就买两套。',
    '我在找一个，我在找一个人陪另一个人。',
    '他们想要，想要的东西自己拿。',
    '你给我，给我的那把才是旧的。',
    '咱们是应该，是不是应该还得看具体条件？',
    '确定上午，呃，是下午，最终还得等上级的消息。',
    '我要一箱，呃，一瓶水能解渴吗？',
    '我们不是，我们就是两个独立的人。',
    '跟我们，跟我说一说都行。',
    '昨天想买两条毛巾和一双袜子，毛巾改成三条是他提的建议。',
    '客人说过我给你拿饭，不对，你给我拿饭。',
    '给你们，给你看一下这道题，两个称呼都要。',
    '三号桌上热菜，五号桌上凉菜，三号桌改上豆腐还没定。',
    '说的是早上，呃，是晚上，那是猜测。',
    '第一队去车站，第二队去广场，第一队改去广场是备用方案。',
    '我订的是单人间，呃，双人间也要一间。',
    '洗车过程中，嗯，洗车完了以后，这两个阶段都要检查。',
    '会议大概有二十个代表，准确是十八个学生。',
    '老郭说周一，不对，周二。这是他当时的原话。',
    '它能装大约十个盘子，准确是八个碗。',
    '一个在白天，一个在晚上。白天改成夜里只是建议。',
)
SCOPE=('manual','important','accepted','presence','overlap','hiddenSpeech','incompleteCheck','gapReview',
       'pairedReview','clockReview','keepSpeaker','humanReview','timeReview','multipleSpeakers')


def negatives():
    for x in SENTENCES:
        for suffix in (*PRESERVE,*SENSITIVE):
            for stop in ('，','。'):
                yield 'tail',x+stop+suffix+'。',{}
        for kind in SCOPE:
            yield 'review',x+'。',dict(audit={kind:1})
        yield 'terms',x+'。',dict(terms=(x.partition('，')[0],))
        yield 'context',x+'。',dict(context='前面是口述原文，全部照抄。')
    for who,how in itertools.product(REPORTS,ATTRIBUTION):
        for predicate in ('星期三报到，不对，星期四报到','先留六个，不对，先留八个','我要先，我要先回去一趟'):
            yield 'reported',who+how+predicate+'。',{}
    for text in NATURAL:
        yield 'natural',text,{}


def endings():
    repeats=(
        ('音响旁边摆着电动剃须刀','电动剃怎么拆刀片'),
        ('他们打样的是指纹识别模块','指纹识坏了要送哪里去修'),
        ('阳台上有套折叠晾衣架','折叠晾的挂架松了'),
        ('我拿过一支电子测温计','电子测的表面摸着发烫'),
        ('手边这包是食品干燥剂','食品干的包装破掉了'),
        ('下个节目是社区合唱团','社区合周日换到哪个厅排练'),
        ('半夜要关上庭院自动喷淋装置','庭院自能调节吗'),
        ('门口有台智能扫地机器人','智能扫能清理宠物毛吗'),
        ('我找那个微型壳的保护片','微型相机硅胶防护壳需要定做'),
        ('我要那种电子仪的开关','电子湿度测量仪能单换开关吗'),
    )
    breaks=('按原文照写','我就故意这样念','别补全','简称就这么叫','上句和下句说的不是一件事',
            '那是我给它取的网名','品牌不要改','其实说的是另一种','再强调一次','原样保留',
            '这是不同的人说的','这是题目里的原话','保留这个停顿','按录音保留','还没决定')
    for a,b in repeats:
        for qualifier in breaks:
            yield a+'。'+b+'，'+qualifier+'。','',()
            yield b+'，'+qualifier+'。',a+'。',()
            yield qualifier+'。'+a+'。'+b+'。','',()
        yield b+'。',a+'。',(b[:3],)
    # These fragments themselves are valid words in the follow-up.
    for a,b in (
        ('我们去市图书馆','市图书的流通量在增加'),
        ('准备一把多用剪刀','多用剪的方式处理一下'),
        ('他们在升级无线网络设备','无线网能不能用了'),
        ('这台打印机有问题','打印机的电源没有接好'),
        ('校门旁边是自行车修理店','自行车的链条坏了'),
        ('打开桌面录音设备','桌面录的文件不要删'),
        ('我们试了一种冷冻干燥剂','冷冻干的和晒干的各有特点'),
        ('这里卖的是组合烟气报警器','组合烟的价格涨了'),
        ('我调过机房空气调节器','机房空气太湿了'),
        ('我用了蓝牙耳机充电盒','蓝牙耳机的右耳有杂音'),
        ('书上介绍了中国古代建筑','中国古代的瓷器有哪些特点'),
        ('还要去火车站候车室','火车站怎么走'),
        ('刚办完健身房会员卡','健身房周末几点开'),
        ('刚入手一副运动眼镜收纳盒','运动眼镜能不能防风'),
        ('搞定了机房自动控制设备','机房自动关灯'),
    ):
        yield a+'。'+b+'。','',()
        yield b+'。',a+'。',()


def hints():
    yield from endings()
    for (a,b),stop in itertools.product(PAIRS,HINTS):
        yield a+'。'+b+'。'+stop+'。','',()
        yield stop+'。'+a+'。'+b+'。','',()
        yield b+'。',a+'。'+stop+'。',()
        yield stop+'。'+b+'。',a+'。',()
    for a,b in PAIRS:
        yield b+'。',a+'。',(b[:2],)


def run(root,backend,answer,part):
    sys.path[:0]=[str(root),str(root/'model')]
    import polish19,resolvefields19 as pending,termreview19,tracewords19 as add
    if backend=='cuda':
        import torch
        torch.cuda.set_per_process_memory_fraction(.14)
    e=polish19.Editor(root/'model',threads=1,backend=backend,faithful=True)
    e.warm()
    cases=[]
    errors=[]
    from collections import Counter
    totals=Counter()
    for tag,t,options in negatives():
        cases.append([tag,t,options])
        candidates=[pending.review(e,t,(t,{}),**options)]
        if part=='engine':
            candidates.append(polish19.revise(e,t,**options))
        for val,trace in candidates:
            if any(v and 'fallback' in k.lower()for k,v in trace.items()):
                raise RuntimeError('Fallback')
            if val!=t:
                errors.append([tag,t,val,options,trace])
                break
        totals[tag]+=1
    for text,history,terms in hints():
        candidates=[add.resolve(e,text,history,terms,(text,{}))]
        options=[add.hint(e,text,history,terms)]
        cases.append(['history',text,history,list(terms)])
        if part=='engine':
            candidates.append(e.analyze(text,context=history,terms=terms))
            options.append(termreview19.inspect(e,text,history,terms))
        for value,trace in candidates:
            if any(v and 'fallback' in k.lower()for k,v in trace.items()):
                raise RuntimeError('Fallback')
            if letters(value)!=letters(text):
                errors.append(['reference',text,history,value,trace])
                break
        if any(options):
            errors.append(['hint',text,history,*options])
        totals['history']+=1
    doc=dict(n=len(cases),counts=dict(totals),suite=digest(Path(__file__)),source=fingerprint(cases),
             engine=digest(root/'polish19.py'),part=part,failed=len(errors),errors=errors)
    save(answer,doc)
    print(totals,len(cases),len(errors),Counter(z[0]for z in errors),flush=True)
    if errors:raise SystemExit(1)


if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('model',type=Path)
    p.add_argument('out',type=Path)
    p.add_argument('--backend',choices=('cuda','cpu'),default='cpu')
    p.add_argument('--part',choices=('engine','layer'),default='engine')
    a=p.parse_args()
    run(a.model,a.backend,a.out,a.part)

