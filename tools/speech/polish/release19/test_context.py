"""Adversarial context checks for neighbouring objects, terms, aliases and actors.

A noun repeated by itself can refer to a different thing than a longer
phrase in the previous clause. An accidental statement of a number, address
or cancellation also cannot be expanded from the preceding heading.
"""
from pathlib import Path
import sys
import argparse
from collections import Counter
from hashlib import sha256
import json

OBJECTS=(
    ('皮鞋','展示架','可以用水洗吗'),('耳机','收纳盒','的电池能换吗'),('键盘','防尘罩','的按键坏了'),('水壶','清洁套','的盖子掉了'),
    ('手表','展示盒','的电池在背面'),('相机','防潮箱','的镜头能拆吗'),('书包','收纳柜','的拉链卡住了'),('咖啡','过滤杯','能放进冰箱吗'),
    ('窗帘','伸缩架','可以机洗吗'),('羊毛','保暖垫','能用水洗吗'),('衬衫','包装袋','的领口有点紧'),('纸张','储物箱','的尺寸是多少'),
    ('台灯','保护罩','的开关有问题'),('果汁','搅拌杯','能放进冰柜吗'),('毛巾','收纳桶','能拆开洗吗'),('手机','充电器','的声音有点小'),
    ('画册','包装袋','的封面要重画'),('游戏','操作指南','的声音关了吗'),('钢琴','练习册','的按键有问题'),
    ('日语','学习手册','里有很多外来词'),('地理','知识图册','里有很多术语'),
    ('鲸鱼','观察手册','的声音很特别'),('昆虫','分类图鉴','的声音很好听'),('鲜花','包装袋','能放进冰箱吗'),('森林','摄影画册','里面有好多鸟'),
    ('刺绣','入门手册','可以机洗吗'),('词典','收纳架','的封面上有图'),('皮包','清洗手册','能用水洗吗'),('棉麻','沙发垫','可以机洗吗'),
    ('唱片','收纳架','的声音有点杂'),('书本','陈列架','的封面很好看'),('茶叶','密封罐套','的包装很好看'),('电脑','双肩包','的接口看不清'),
    ('吉他','入门手册','的声音有点小'),('游泳','训练手册','能换气吗'),('背包','整理手册','的肩带断了'),
    ('冰箱','除味盒','的开关在哪'),('眼镜','收纳盒','能用水洗吗'),('风筝','制作手册','能折起来吗'),
    ('杯子','储物架','的盖子不见了'),('桌子','清洁套','的尺寸大概多少'),('灯泡','更换指南','能拆吗'),
    ('枕头','储物柜','的尺寸是多少'),('皮革','防滑垫','能水洗吗'),('汽车','保暖坐垫','的开关在哪'),('电池','充电器','能放多久'),
    ('瓷器','收藏手册','能用水洗吗'),('羊绒','保暖外套','能机洗吗'),('油画','鉴赏指南','的边角有点磨损'),('插画','入门手册','的尺寸要多大'),
    ('可乐','保温杯','的包装换了'),('纸巾','收纳盒','能放进烤箱吗'),('椅子','防滑垫','能折起来吗'),('电脑','防尘罩','的屏幕要多大'),
    ('玩具','收纳箱','能拆开吗'),('面包','保鲜盒','的包装能扔吗'),
    ('照片','纪念册','的边角翘起来了'),('童装','款式图册','的尺寸比较小'),('花草','培育手册','能放进家里吗'),
    ('漫画','入门手册','的封面换了吗'))

PAIRS=(
    ('滑雪训练基地','滑雪基地'),('养老保险登记表','养老登记表'),('设备质量验收报告','设备报告'),
    ('村镇规划管理办公室','村镇办公室'),('职业技能资格证书','职业证书'),('海滨文化体育中心','海滨中心'),
    ('夏季登山活动指南','夏季指南'),('数码胶片扫描仪','数码扫描仪'),('红星儿童医院','红星医院'),
    ('西湖音乐节门票','西湖门票'),('扶梯安全操作手册','扶梯手册'),('钢琴演奏会海报','钢琴海报'),
    ('宿舍检查安排表','宿舍表'),('岭南传统文化展','岭南展'),('春天旅行笔记本','春天本'),
    ('科普教育活动纪念册','科普册'),('森林资源普查站','森林站'),('长风南路','长丰南路'),
    ('晓风文化馆','小枫文化馆'),('职工宿舍楼','职工宿舍娄'),('罗平东街','罗坪东街'),
    ('海棠东路','海塘东路'),('晨曦广场','晨熙广场'),('园林图鉴','园林图建'),
    ('屋顶花园','屋顶花源'),('临海商业银行','林海商业银行'),('西岸停车场','西案停车场'))


def examples():
    # Carry history both inline and through the read-only context API.
    for head,part,prop in OBJECTS:
        for first in ('我买了','刚看到','我想买','我收到了'):
            a,b=first+head+part+'。',head+prop+'。'
            yield 'object',a+b,'',()
            yield 'context',b,a,()
        a='我刚换了一个'+head+part+'。'
        b=head+prop+'。'
        yield 'term',a+b,'',(head,)
        yield 'quote','请保留原话。'+a+b,'',()
    for full,short in PAIRS:
        for first,last in (
            ('前面有个','在另一边'),('我刚说的是','是另外一个名字'),('原来的叫','现在是这个名字'),
            ('他说的是','是我选的'),('我记的是','才是你说的那个'),('我看到','和它没有关系'),
            ('甲方写','是乙方写的'),('有人提过','才是我们要去的'),('全名是','是我用的简称'),
            ('通知写着','是另一条记录'),('别写成','才对'),('不能发给','才是收件人')):
            a,b=first+full+'。',short+last+'。'
            yield 'contrast',a+b,'',()
            yield 'split',b,a,()
        a,b='我说的是'+full+'。',short+'在这。'
        yield 'literal',a+b,'',(short,)
        yield 'external',b,a,(short,)


def digest(obj):
    return sha256(json.dumps(obj,ensure_ascii=False,sort_keys=True).encode()).hexdigest()


def check(root,backend,limit=0,details=False):
    sys.path[:0]=[str(root),str(root/'model')]
    from polish19 import Editor
    from termreview19 import inspect
    editor=Editor(root/'model',backend=backend,threads=2,faithful=True)
    editor.warm()
    rows=list(examples())
    assert len(rows)==len(set(rows))
    if limit:rows=sorted(rows,key=digest)[:limit]
    errors=[]
    stats=Counter()
    cases=Counter()
    for n,(k,x,prior,terms) in enumerate(rows):
        y,info=editor.analyze(x,context=prior,terms=terms)
        assert not any(v and 'fallback' in key.lower() for key,v in info.items())
        cases[k]+=1
        if x!=y:
            errors.append((k,x,prior,y))
            stats['changed']+=1
        else:
            hint=inspect(editor,x,prior,terms)
            if hint:
                a,b=hint['location'],hint['donor']
                s,t=hint['shorter'],hint['longer']
                assert x[a:a+len(s)]==s
                assert (prior if hint['prior'] else x)[b:b+len(t)]==t
                stats['hints']+=1
                if terms:stats['termHints']+=1
        if n%100==99:print(n+1,dict(stats),flush=True)
    return dict(n=len(rows),failed=len(errors),counts=dict(cases),source=digest(rows),
                stats=dict(stats),examples=errors if details else [])


if __name__=='__main__':
    q=argparse.ArgumentParser(description=__doc__)
    q.add_argument('model',type=Path)
    q.add_argument('output',type=Path)
    q.add_argument('--backend',choices=('cuda','cpu'),default='cpu')
    q.add_argument('--limit',type=int,default=0)
    q.add_argument('--details',action='store_true')
    opt=q.parse_args()
    doc=check(opt.model,opt.backend,opt.limit,opt.details)
    with opt.output.open('x',encoding='utf8')as f:
        json.dump(doc,f,ensure_ascii=False,indent=2)
    print(doc['n'],doc['failed'],doc['stats'])
    if doc['failed'] or doc['stats'].get('termHints'):sys.exit(1)
