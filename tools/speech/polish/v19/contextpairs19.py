"""Adversarial pairs of real abbreviations and broken names. Development only."""
from pathlib import Path
import sys,json,argparse
from collections import Counter

NAMES=[
  ('无线麦克风接收器','无线接收器','无线麦收器'),
  ('校园网认证管理系统','认证系统','校园网理系统'),
  ('图书馆自助服务机','自助机','图书馆务机'),
  ('新能源汽车充电站','新能源充电站','新能源电站'),
  ('航空航天产业园','航天产业园','航空业园'),
  ('城市公共交通卡','城市交通卡','城市通卡'),
  ('智能餐厅点餐软件','点餐软件','智能餐件'),
  ('儿童科学体验中心','儿童中心','儿童验中心'),
  ('博物馆志愿者服务台','博物馆服务台','博物馆务台'),
  ('高速公路收费站','高速收费站','高速费站'),
  ('人工智能研究院','人工智能院','人工究院'),
  ('电子商务运营平台','电商平台','电子商平台'),
  ('语音识别输入法','语音输入法','语音入法'),
  ('企业资源管理系统','企业管理系统','企业源管理系统'),
  ('中央空调控制面板','空调面板','中央空板'),
  ('家庭影院音响设备','音响设备','家庭响设备'),
  ('实验室通风控制器','通风控制器','实验室制器'),
  ('铁路旅客服务中心','铁路服务中心','铁路务中心'),
  ('空气质量检测仪','空气检测仪','空气测仪'),
  ('照明设备管理后台','管理后台','照明备管理后台'),
  ('光伏组件回收项目','光伏项目','光伏收项目'),
  ('办公大楼访客登记表','访客表','办公大记表'),
  ('防汛物资调配中心','物资调配中心','防汛配中心'),
  ('校园足球训练基地','足球基地','校园足基地')
]


def examples():
    for term,short,gap in NAMES:
        lead='我们这次要看的是'+term+'。'
        target='请查一下'+term+'的介绍。'
        for tag,context,x,y in (
          ('gap',lead,target.replace(term,gap),target),
          ('intact',lead,target,target),
          ('competing',lead+'还有'+short+'。',target.replace(term,short),target.replace(term,short)),
          ('abbreviation',lead+'我平时管它叫'+short+'。',target.replace(term,short),target.replace(term,short)),
          ('deictic',lead+'我懒得念那么长。',target.replace(term,short),target.replace(term,short)),
          ('two-sites',lead+'旁边新开了一家店。','我也想看看'+short+'的介绍。','我也想看看'+short+'的介绍。'),
          ('comparison',lead,'这个'+term+'和'+short+'有什么区别？','这个'+term+'和'+short+'有什么区别？'),
          ('corrected',lead+'我刚刚念错了。',target.replace(term,gap),target.replace(term,gap)),
          ('discourse',lead+'后面是别的内容。',target.replace(term,gap),target.replace(term,gap)),
          ('contrast',lead,'同名的'+gap+'在另一个地方。','同名的'+gap+'在另一个地方。'),
          ('protected',lead,'请照录，'+gap+'。','请照录，'+gap+'。')):
            yield tag,context,x,y


def run(root,backend="cpu"):
    sys.path[:0]=[str(root),str(root/'model')]
    from polish19 import Editor
    from field19 import letters
    model=Editor(root/'model',backend=backend,threads=2)
    model.warm()
    total=Counter()
    records=[]
    for tag,c,x,y in examples():
        for use_context in (False,True):
            src=x if use_context else c+x
            tgt=y if use_context else c+y
            v,trace=model.analyze(src,context=c if use_context else '')
            result='ok' if letters(v)==letters(tgt) else 'hold' if letters(v)==letters(src) else 'wrong'
            total[tag,result]+=1
            records.append(dict(task=tag,turn=use_context,context=c,x=x,y=y,output=v,status=result,trace=trace))
    print(len(records),total)
    return records


if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('folder',type=Path)
    p.add_argument('output',type=Path)
    p.add_argument('--backend',choices=['cpu','cuda'],default='cpu')
    a=p.parse_args()
    a.output.write_text(json.dumps(run(a.folder,a.backend),ensure_ascii=False,default=str),encoding='utf-8')
