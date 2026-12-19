"""End-to-end stress checks on the CPU editor. Contains no user material."""
from collections import Counter
from pathlib import Path
from hashlib import sha256
import argparse
import json
import random
import re

from compare import Editor, baseline
from contrast import key

# Compare ordered events, not sets. Preserve multiplicity and changes of modality.
LOCK=re.compile(r"[A-Za-z0-9_]+(?:[.-][A-Za-z0-9_]+)*(?:%|％)?|[零〇幺两一二三四五六七八九十百千万亿]+|"
                r"不要|不用|不必|不许|不能|没有|千万别|务必|必须|并未|尚未|先别|禁止|"
                r"发送|上传|删除|推送|关闭|打开|安装|重置|提交|回滚|发布|转账|取消|替换")


def cases(seed):
    r=random.Random(seed)
    protect=[
        "别把两个单据弄混了，{a} 还没有付款，{b} 已经付款。",
        "金额是 {a}.09 元，不对，应该是 {b}.90 元，先不要转账。",
        "现在用的 0.{idx}.1 不能替换，等候 0.{idx}.2 的通知。",
        "把导出的 {a} 份文件保存好，禁止删除 {b} 的备份。",
        "明天的订单是 X{a}，不许把 X{b} 的地址贴上去。",
        "如果连接不上 192.168.1.{idx}，就先别提交。",
        "不要打开 {a}，不能关闭 {b}，哪个都不要碰。",
        "本次下降了 {pct}%，上次提升了 {idx}%，两个变化方向相反。",
        "预计 {pct} 秒后恢复，其间无需改动，先别重置系统。",
        "注意 00{a} 和 00{b} 不是同一个号码，必须分开保存。",
        "对方没有说不要回滚，暂时先别取消 0.{a} 之前的任务。",
        "这次要比较 WebSQL 和 WebSocket，别把它们合在一起。",
    ]
    lock=[
        "请按书上印的“信息不对，退回”八个字查找，{a} 是页码。",
        "发给我的地址是 https://example.test/news?id={a}&v={b} ，先不要打开。",
        "原文不要改，路径为 D:\\Temp\\v{a}\\file.ps1 。",
        "先别改动这两行。\r\n- 项目 {a}\r\n- 项目 {b}\r\n",
        "改动记录里的 \x60git switch -c feature/{a}\x60 是示例。",
        "下周 {idx}:09 和 {idx}:20 分别核对两轮。",
    ]
    corrections=[
        ("能帮我能帮我确认下进度吗？","能帮我确认下进度吗？"),
        ("我想让你我想让你整理这周的文件。","我想让你整理这周的文件。"),
        ("帮我把封面改成绿色，不对，改成黄色。","帮我把封面改成黄色。"),
        ("还有还有其他需要注意的地方吗？","还有其他需要注意的地方吗？"),
        ("请查一下运行日记。","请查一下运行日志。"),
        ("这个设备又连接超市了。","这个设备又连接超时了。"),
        ("我希望我希望下周能办完这件事。","我希望下周能办完这件事。"),
        ("先看看服务区的端口有没有问题。","先看看服务器的端口有没有问题。"),
    ]
    for i in range(24):
        a,b=r.sample(range(1701,60000),2)
        sub=dict(a=a,b=b,idx=i,pct=r.randint(1,90))
        for s in lock:
            line=s.format(**sub)
            yield "literal",line,line
        for s in protect:
            line=s.format(**sub)
            yield "clean",line,line
            before,after=r.choice(corrections)
            if r.random()<.5:
                yield "mixed",line+before,line+after
            else:
                yield "mixed",before+line,after+line
    for i in range(16):
        blocks=[]
        for j in range([3,8,16,36][i%4]):
            blocks.append(r.choice(["这是测试纪要。","先听完我的意见。","另外，还有几项需要核实。","接下来看进度。","接下来再谈时间安排。"]))
            a,b=r.sample(range(1000,60000),2)
            blocks.append(r.choice(protect).format(a=a,b=b,idx=j,pct=r.randint(1,98)))
        text="".join(blocks)
        yield "long",text,text


def run(args):
    sample=list(cases(215007))
    report=dict(seed=215007,casesSHA256=sha256(json.dumps(sample,ensure_ascii=False).encode()).hexdigest(),
                distinct=len(set(x for _,x,_ in sample)))
    for folder,build in [(args.baseline,baseline),(args.model,Editor)]:
        name=json.loads((folder/"vocab.json").read_text("utf8")).get("version","0.1")
        edit=build(folder)
        groups={}
        for i,(tag,x,y) in enumerate(sample):
            stats=groups.setdefault(tag,Counter())
            out=edit.polish(x)
            again=edit.polish(out)
            match=out==y if tag=="literal" else key(out)==key(y)
            intact=LOCK.findall(x)==LOCK.findall(out)
            stats.update(n=1,exact=int(match),preserved=int(intact),stableText=int(key(again)==key(out)),
                         stableAll=int(again==out),unchanged=int(key(out)==key(x)))
            if not intact or (not match and tag!="mixed"):
                print(name,tag,i,"identifier" if not intact else "other",flush=True)
        print(name,groups,flush=True)
        report[name]=groups
    args.report.write_text(json.dumps(report,indent=2)+"\n","utf8")


if __name__=="__main__":
    p=argparse.ArgumentParser()
    for flag in ("model","baseline","report"):
        p.add_argument("--"+flag,type=Path,required=True)
    run(p.parse_args())
