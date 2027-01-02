"""Development diagnostics for the newly supported spellings, not a blind ASR test."""
from pathlib import Path
import argparse
import json
from collections import Counter
from compare import Editor,baseline
from contrast import key

PROBES=[
    ("接下来几天的天汽怎么样？","天气"),
    ("窗外的汽温在慢慢上升。","气温"),
    ("这样的环镜对眼睛不太好。","环境"),
    ("这份纸质资聊暂时找不到了。","资料"),
    ("我们明早去爬山，空气失度大吗？","湿度"),
    ("看来这项工做很费力气。","工作"),
    ("路口附近的交痛非常拥堵。","交通"),
    ("每隔半个小时测一次温渡。","温度"),
    ("这次旅型要带哪些东西？","旅行"),
    ("院子里摆了许多盆植勿。","植物"),
    ("我们提前到达了试验所在的城是。","城市"),
    ("去医院时记得带上保显单。","保险"),
    ("这批零件的制量和上次一样吗？","质量"),
    ("不了解本地的气候就很难安排计化。","计划"),
    ("餐桌到窗户的距里够宽吗？","距离"),
    ("我看不清这份分晰报告。","分析"),
    ("这所学效离车站有多远？","学校"),
    ("山上的景涩真美。","景色"),
    ("两种植物之间是有区分的，需要提供正明。","证明"),
    ("能不能给我一份新校舍的结够示意图？","结构"),
]
SAFE=[
    "你下班的时候请帮我看看照片。","汉字的读音要和原文保持一致。","商店有许多电器，价格各不相同。",
    "会议室里的人正好会意地点点头。","新的天气预报已经发布。","他们的名字不能写错。",
    "有事请第一时间通知我。","从火车站出来有人帮忙运书。","请在软件里显式声明变量。",
    "我叫申林，朋友都叫我小申。","这个问题不是这样看的。","不要去改变写成天汽的原词。",
    "小朋友喜欢自己动手制作。","学校那边已经联系好了。","他不想在公司里谈工作的事情。",
    "我站在山坡上看风景，心情特别好。","我是一名爱好摄影的旅行者。","我要的是一段影像的原音。",
    "路边小店老板姓高，名字叫高渡。","我的位子在过道旁边。",
]


def test(work,baseline_model,report):
    spec=json.loads((work/"speech-cal"/"vocab.json").read_text("utf8"))["spokenLexicon"]
    probes=[]
    for x,label in PROBES:
        options=[b for b in spec.get(label,[]) if b in x]
        if len(options)!=1:
            raise ValueError(label)
        probes.append((x,x.replace(options[0],label)))
    result={}
    for name in ["0.4","s8","scal"]:
        e=baseline(baseline_model) if name=="0.4" else Editor(work/("model-"+name))
        metric=Counter()
        for x,y in probes:
            metric.update(hit=int(key(e.polish(x))==key(y)),targetKept=int(key(e.polish(y))==key(y)))
        for x in SAFE:
            metric.update(kept=int(key(e.polish(x))==key(x)))
        result[name]=metric
        print(name,dict(metric))
    report.write_text(json.dumps(result,indent=2),"utf8")


if __name__=="__main__":
    p=argparse.ArgumentParser()
    for arg in ("work","baseline_model","report"):
        p.add_argument(arg,type=Path)
    test(**vars(p.parse_args()))
