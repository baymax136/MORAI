"""Stress test recovery after an interruption. Development checks only."""
from pathlib import Path
import argparse
from collections import Counter
from bench19 import start,runtime
from field19 import digest,save,fingerprint
from stressnoun19 import SPACER,BREAK
from stressprior19 import NOUNS,GAPS
PAIRS=(('社区卫生服务中心','社心'),('社区文化中心','社心'),('机车维修服务站','机站'),('学员名单登记表','学表'),
       ('城市道路救援服务站','城站'),('社区服务中心','社心'),('流动人口登记表','流表'),
       ('全国青少年绘画大赛','全赛'),('道路救援服务站','道站'),('课程签到登记表','课表'),
       ('学校体育活动中心','学心'),('舞台节目登记表','舞表'),('夜间列车时刻表','夜表'),
       ('厨房油烟净化控制器','厨器'),('计算机操作系统','计统'),('海洋保护工作站','海站'),
       ('城东文化艺术活动中心','城东动中心'),('田径运动大赛','田赛'),('办公家具报价统计表','办表'),
       ('五金材料供应站','五站'),('学术报告展示厅','学厅'),('全国摄影大赛','全赛'),
       ('全国机器人大赛','全赛'),('志愿活动登记表','志表'),('物品收发登记表','物表'),
       ('访客信息登记表','访表'),('网络操作系统','网统'),('公路检查工作站','公站'),
       ('办公室照明控制系统','办公制系统'),('厨房油烟净化系统','厨房化系统'),
       ('企业资源管理系统','企业理系统'),('设备维修操作指南','设备作指南'),
       ('电动汽车维修服务站','电动汽车务站'),('物资调度管理系统','物资理系统'),
       ('电力设备检查登记表','电力设记表'),('医院来访登记表','医表'))
VALID=(('全国青少年绘画大赛','国赛'),('学院音乐比赛','院赛'),('园区服务中心','园区中心'),
       ('服务机构登记表','服务表'),('志愿者活动中心','活动中心'),('城市应急指挥中心','市中心'),
       ('流动人口登记表','人口登记表'),('风力电动控制系统','风力系统'),('游戏指挥中心','游戏中心'),
       ('社区老年活动中心','老年中心'),('足球选拔比赛','球赛'),('社区文化服务中心','社区中心'),
       ('公路交通服务站','公路站'),('城镇数据中心','数据中心'),('火车维修工作站','火车站'),
       ('城市调度中心','城中心'),('设计部门活动室','设计室'),('图书借阅管理系统','图书系统'),
       ('办公楼清洗方案','办公方案'),('行政流程管理系统','行政系统'),('道路交通运输服务站','道站'))
def cases():
    for term,abr in PAIRS+GAPS:
        head='刚看见了'+term+'。'
        y='请问'+abr+'具体在哪里？'
        yield 'challenge',head,y,y.replace(abr,term)
        for intro in ('我们习惯简称它。','我只用了开头和结尾。','注意别做改动。','不用自动补全。','我喜欢短名字。','还是逐字记下来吧。',
                      '我换个话题。','这是另外一个项目。','刚才那个已经作废。','下句是专有名词。','她刚才说的记错了。','下边要对比两种发音。',
                      '接下来念一句台词。','请照着原话记。','上面说的是负责人。','后来又换了招牌。','我还看到一个叫'+abr+'的。','我用的是它的缩略语。'):
            yield 'scope',head+intro,y,y
        for x in ('他就叫'+abr+'。',abr+'公司已经搬家了。','这叫'+abr+'。',abr+'老师在家吗？',
                  '我说的是这两个字，'+abr+'。','我还要买一本'+abr+'。','换一个叫'+abr+'的。','我还要买'+abr+'吗？',
                  '我家住在'+abr+'街。','另一家叫'+abr+'。','我在写'+abr+'这几个字。','什么地方有个叫'+abr+'的站点？'):
            yield 'choice',head,x,x
        yield 'contested',head+'我又看到'+term[0]+'综合'+term[1:]+'。',y,y
        yield 'repeat',head+'门口还有个'+abr+'。',y,y
    for term,abr in VALID+tuple((b,a)for a,b in NOUNS):
        for x in ('我去'+abr+'看了一眼。','你看'+abr+'好不好？','那个'+abr+'挺大的。','我们家也有'+abr+'吗？','附近的'+abr+'很好看。'):
            yield 'valid','这里拍的是'+term+'。',x,x
    for x in ('流表的匹配项没下发。','交换机的流表在哪里？','再发一张流表试试。','请问流表能不能清空？',
              '清除流表之前先备份。','从数据包开始看流表的计数。'):
        yield 'specialty','桌子上放着流动人口登记表。',x,x


def main(a):
    import torch,farjoin19
    torch.cuda.set_per_process_memory_fraction(.13)
    e,_=start(a.model)
    bank=list(cases())
    counts=Counter()
    errors=[]
    log=[]
    for j,(kind,prior,t,y) in enumerate(bank):
        history=prior+(SPACER if j%2 else BREAK)
        for mode,text,p,expected in [('full',history+t,'',history+y),('prior',t,history,y)]:
            key=mode+'_'+kind
            counts[key]+=1
            out,meta=farjoin19.review(e,text,p,(text,{}))
            if out!=text:
                counts[key+'_edits']+=1
                if out!=expected:errors.append((j,key,t,out[-50:]))
            log.append((j,key,out))
            if kind=='challenge' or a.complete:
                value,stats=e.analyze(text,context=p)
                assert not any(v and 'fallback'in k.lower()for k,v in stats.items())
                log.append((j,key,value))
                if kind!='challenge':
                    if value!=text:errors.append((j,key+'_pipeline',t,value[-50:]))
                    continue
                if value==expected:counts[key+'_pipeline']+=1
                elif value!=text:errors.append((j,key+'_pipeline',t,value[-50:]))
    save(a.report,dict(complete=a.complete,counts=counts,errors=errors,model=e.config['checkpoint'],runtime=runtime(a.model),
                       cases=fingerprint(bank),output=fingerprint(log),script=digest(Path(__file__))))
    print(counts,len(errors))
    if a.require:assert not errors and min(counts[k+'_challenge_pipeline']for k in ('full','prior'))>=2

if __name__=='__main__':
    if not __debug__:raise RuntimeError('Checks required')
    p=argparse.ArgumentParser()
    p.add_argument('model',type=Path)
    p.add_argument('report',type=Path)
    p.add_argument('--complete',action='store_true')
    p.add_argument('--require',action='store_true')
    main(p.parse_args())
