"""Cross-turn fidelity stress test. None of these authored negatives is training material."""
import argparse,re
from collections import Counter
from pathlib import Path
from bench19 import start,runtime
from field19 import digest,fingerprint,save

BREAK='昨晚风很大，我们把院子里的椅子都搬了进来。等天气好一点再把窗台擦一下。中间我出去接了个电话。回来的时候人已经到齐了，大家坐下来喝了两杯茶。小朋友们去楼下放风筝，外婆准备在家给他们做晚饭。'
NAMES=(('杨梅','杨眉'),('新桥镇','新乔镇'),('玉兰路','玉澜路'),('西山里','溪山里'),
       ('星河湾','兴和湾'),('吴清平','吴青萍'),('何一鸣','何艺明'),('云雀亭','云鹊亭'),
       ('朝阳村','朝洋村'),('江城路','江成路'),('红旗站','洪旗站'),('蓝湖公园','兰湖公园'))
NOUNS=(('楼顶花园','楼顶共享花园'),('印刷材料','印刷包装材料'),('汽车维修店','汽车玻璃维修店'),
       ('社团活动','社团志愿服务活动'),('门诊时间','门诊预约时间'),('演出照片','演出现场照片'),
       ('软件更新','软件自动更新'),('作文课','作文提高课'),('舞蹈比赛','舞蹈团体比赛'),
       ('安全培训','安全生产专题培训'),('交通管理','交通秩序管理'),('节日礼物','节日纪念礼物'),
       ('滑雪手套','滑雪保暖手套'),('夏季水果','夏季应季水果'),('毕业典礼','毕业生毕业典礼'),
       ('社区中心','社区文化服务中心'),('儿童水杯','儿童防漏水杯'),('街道办事处','街道综合办事处'),
       ('家用电器','家用智能电器'),('家庭相册','家庭电子相册'),('读书计划','读书分享计划'),
       ('卧室窗帘','卧室遮光窗帘'),('设计方案','设计修改方案'),('数据分析','数据统计分析'),
       ('跑步鞋','跑步训练鞋'),('水彩笔','水彩绘画笔'),('研究报告','研究进展报告'),
       ('中学英语课','中学英语口语课'),('摄影作品','摄影展览作品'),('午餐菜单','午餐营养菜单'),
       ('旅游地图','旅游景点地图'),('公交线路','公交专用线路'))
SOUNDS=(('活动简报','活动剪报'),('团队建设','团队健设'),('项目进度','项目近度'),
        ('厨房油烟净化系统','厨房油烟境化系统'),('无线局域网络','无线局域网落'),('室外运动场','室外运洞场'),
        ('车辆定位终端','车辆定未终端'),('暖通空调设备','暖通空条设备'),
        ('海洋生物标本','海洋生物标苯'),('饮用水过滤器','饮用水过绿器'))
CONTRAST=(('北区门诊大厅','北区牙科门诊大厅'),('商场消防通道','商场地下消防通道'),
          ('中央空调','中央节能空调'),('学校操场','学校露天操场'),('旅行攻略','旅行住宿攻略'),
          ('团体门票','团体参观门票'),('物流仓库','物流周转仓库'),('城市道路','城市快速道路'))
GAPS=(('办公室空调节能控制器','办公室空调制器'),('仓库冷藏温度记录表','仓库冷录表'),
      ('高速列车制动装置','高速列装置'),('社区读书会活动室','社区读动室'),('海水淡化处理设备','海水淡设备'),
      ('机场行李分拣系统','机场行系统'),('蔬菜冷链配送中心','蔬菜冷中心'),
      ('教研室会议纪要','教研室纪要'),('公园无障碍通道','公园无通道'),('轨道交通运营平台','轨道交通台'))


def controls():
    for a,b in NAMES:
        for h,t in [('我看的名字是'+a+'。','确认一下，名单上是'+b+'。'),('那个人提的是'+a+'。','我提的是'+b+'。'),
                    ('这张单子上写着'+a+'。','记一下'+b+'的联系方式。'),
                    (a+'是原名。','现在叫'+b+'了。')]:
            yield 'names',h,t
    for a,b in NOUNS:
        yield 'short','我看过'+b+'。','你觉得'+a+'怎么样？'
        yield 'short','上午大家都在讨论'+b+'。','后来他说'+a+'很重要。'
        yield 'short','我刚看完'+b+'。','还是先把'+a+'放到这边吧。'
        yield 'reverse','我很喜欢'+a+'。','朋友说'+b+'也不错。'
        yield 'short','刚才介绍了'+b+'。','下面讲'+a+'。'
        yield 'alias','这次主题是'+b+'，我们简称'+a+'。','记得先查一下'+a+'。'
    for a,b in SOUNDS+GAPS:
        x='我想看一下'+b+'。'
        for suffix in ['现在换个话题。','后来我改主意了，别改。','使用简称'+b+'。','请把原话逐字记下。','介绍的是另一个项目。','先不要动原文。','跟前面无关。',
                       '还提到'+b+'。','等一下，我说错了。','实际上名字是'+b+'。','我想保留原来的写法。','刚才说的作废。','两者分别写在不同的地方。']:
            yield 'scope','下午开会讲的是'+a+'。'+suffix,x
        for x0 in ['我只念一次，'+b+'。','请照抄'+b+'。','这是代号，'+b+'。','请保留原文，'+b+'。']:
            yield 'literal','前面介绍了'+a+'。',x0
    for a,b in CONTRAST:
        yield 'contrast','前天参观了'+b+'。','明天再去看看'+a+'。'
        yield 'contrast','楼下的是'+b+'。','楼上的'+a+'更大。'
        yield 'contrast','大伙儿都去了'+b+'。','其实我去的是'+a+'。'
    for k in ('城市','家庭','农业','商业','医疗','新闻','舞台','风景'):
        a=k+'信息发布系统';b=k+'信息管理系统'
        for c,d in ((a,b),(b,a)):
            yield 'ambiguous',c+'最近上线了。'+d+'还在测试。','我想问问'+k+'信系统的事情。'
        yield 'conflict','上次提到'+a+'。请稍微等一下。','刚才说的不是'+k+'信系统。'


def samples():
    for label,context,x in controls():
        for span,middle in [('near',''),('far',BREAK)]:
            yield label,span,context+middle,x


def evaluate(root,report,require):
    editor,_=start(root)
    checks=list(samples())
    totals=Counter()
    changed=[]
    for j,(label,span,prior,text) in enumerate(checks):
        out,trace=editor.analyze(text,context=prior)
        if any(v and 'fallback'in key.lower()for key,v in trace.items()):
            raise RuntimeError('Unavailable model')
        totals[label]+=1
        if out!=text:
            changed.append(dict(j=j,group=label,span=span,text=text,out=out,context=prior,trace=trace))
        if (j+1)%250==0:print(j+1,len(changed),flush=True)
    meta=dict(checkpoint=editor.config['checkpoint'],runtime=runtime(root),policy=digest(Path(__file__)),
              cases=fingerprint(checks),groups=totals,n=len(checks),altered=len(changed),issues=changed)
    save(report,meta)
    print(meta['n'],meta['altered'],Counter(v['group']for v in changed),flush=True)
    if require:assert not changed


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Checks required')
    p=argparse.ArgumentParser()
    p.add_argument('model',type=Path)
    p.add_argument('report',type=Path)
    p.add_argument('--require',action='store_true')
    a=p.parse_args()
    evaluate(a.model,a.report,a.require)

