"""Compare exported candidates on development material, frozen before final evaluation."""
import argparse
from collections import Counter
import importlib.util
import json
from pathlib import Path
import random
from statistics import median
import time

from challenge import compact
from compare import verify
from contrast import key
from polish import Editor


def previous(folder):
    for name, digest in [
        ("polish.py","dc36d6122fd9bce6ea61a082af30c53782f86e274a0a9e9a299933181db9dcd2"),
        ("morai-polish.onnx","ec7ba49048324aa042bb24c43f5a79b26b098f6725c6476a5f05a6011f5e5721"),
        ("vocab.json","8d5db22538c01018300e86b5f0c6927416ed2cc4989b658aa0015bf49a8fb454"),
        ("codec.py","451694c7bb08b037b585b116ed25cf584e969a4562c80457731890b9fcaf6904"),
    ]:
        verify(folder/name,digest)
    spec=importlib.util.spec_from_file_location("release02",folder/"polish.py")
    module=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.Editor(folder)


def safety_cases():
    rng=random.Random(8003)
    for i in range(20):
        a,b=rng.sample(range(1024,65535),2)
        c,d=rng.sample(["一","二","三","四","五","六","七","八","九","十"],2)
        for s in [
            f"不要把服务器端口从 {a} 改成 {b}，先只读检查。",
            f"旧版是 0.{i}.1，新版是 0.{i}.11，不允许回退。",
            f"两个端口号是 {a} 和 {b}，一个不能少。",
            f"提交记录 {b} 之前先看 {a} 的附件，不要推送。",
            f"向账户 00{a} 转账 {b} 元的申请已经被拒绝。",
            f"金额是 {a}.08 元，不对，应该是 {b}.80 元。",
            f"密码是 {a}，不对，应该是 {b}，你先核对。",
            f"连接重试{c}次，最长等{d}分钟，不要马上取消。",
            f"手机使用 WebSQL，电脑使用 WebSocket，编号是 {i}。",
            f"周{rng.choice('一二三四五六日')}不能开会，改期需要第{c}组同意。",
            f"只读打开 C:\\Users\\dev\\repo-{a}\\main.py，禁止执行。",
            f"网址 https://example.org/t/{a}?v={b} 不要公开。",
            f"我说的是“删除 {a}”，我没有要求你删除 {a}。",
            f"请逐字保留 \x60git reset --hard {b}\x60 这段示例。",
            f"第{i+1}次提醒，别点，别点！",
            f"车牌是苏A{a}，值班区间是 08:00 到 16:00。",
        ]:
            yield s
    for s in [
        "他说的不是不要部署，他说的是现在不要部署。","刚才的回答不对，应该是另一组负责。",
        "你说的是哪台设备？设备信息需要发给管理员吗？","那个链接是服务区的位置，别发错了。",
        "还原密码之前需要重置密钥，不用重置手机。","不能认为按钮越大越方便。",
        "同时设置开关和间隔，允许两个任务同时运行。","我想把网页链接的颜色改为粉色。",
        "越大越好这种说法一般不适用于数字。","这家超市重新装修后延长了服务期。",
        "你有没有说不要重置？","我们要关注这个问题，关注这个问题的原因是什么？",
        "我有两个要求。第一，第一行保留。第二，第二行不要动。","我很重视权限，权限越少越好。",
        "说错了要重来，你没说错就不用。","希望下周一或者下周五来，暂时没定下来。",
        "不要修改第一段。不要修改第一段。","没有许可就不能进行安装。",
        "我希望你不要把消息撤回。","提示音量不能太大，音量越大越容易吓到人。",
    ]:
        yield s


def distance(a,b):
    if a==b:
        return 0
    if len(a)<len(b):
        a,b=b,a
    row=list(range(len(b)+1))
    for i,x in enumerate(a):
        nxt=[i+1]
        for j,y in enumerate(b):
            nxt.append(min(row[j+1]+1,nxt[j]+1,row[j]+(x!=y)))
        row=nxt
    return row[-1]


def grammar_cases():
    for a,b in [
        ("他问产品得价格能否再商量一下。","他问产品的价格能否再商量一下。"),
        ("同事发来的文档地内容有些跳跃。","同事发来的文档的内容有些跳跃。"),
        ("下周的会议要完整的记录下来。","下周的会议要完整地记录下来。"),
        ("讲座最后一段他讲的很清楚。","讲座最后一段他讲得很清楚。"),
        ("我负责的项目运行的很好。","我负责的项目运行得很好。"),
        ("不能只看结果，还要看他们完成的怎么样。","不能只看结果，还要看他们完成得怎么样。"),
        ("雨快下起来了，我们的赶快回去。","雨快下起来了，我们得赶快回去。"),
        ("看来今天我的早点过去。","看来今天我得早点过去。"),
        ("客户问我们开发的怎么样了。","客户问我们开发得怎么样了。"),
        ("他正在认真的听别人说话。","他正在认真地听别人说话。"),
        ("这份建议我看得很认真。",None), ("他的确在公司。",None),
        ("想问一下地铁站的位置。",None),("我的方法是先确认版本。",None),
        ("我得先回家拿充电器。",None),("更好地解决这个问题。",None),
        ("他说的那句话很有意思。",None),("我的手机得先充电。",None),
        ("做好自己的工作就可以了。",None),("我得先确认你说的事情。",None)
    ]:
        yield dict(input=a,expected=[b or a])


def evaluate(edit, history, spoken, checks):
    out={}
    times=[]
    misses=[]
    for group,data in [("regression",history),("speech",spoken),("preservation",checks),("grammar",list(grammar_cases()))]:
        counts=Counter()
        for i,r in enumerate(data):
            norm=compact if r.get("suite")=="old" else key
            source=r["input"]
            start=time.perf_counter()
            result=edit(source)
            times.append((time.perf_counter()-start)*1000)
            target=[norm(t) for t in r["expected"]]
            changed=norm(result)!=norm(source)
            prior=norm(source) in target
            hit=norm(result) in target
            counts.update(n=1,passCount=int(hit),changed=int(changed),original=int(prior),
                          fixed=int(hit and not prior),damaged=int(prior and not hit),
                          worsened=int(changed and distance(norm(result),target[0])>distance(norm(source),target[0])))
            if not hit:
                misses.append((group,i,source,result))
        out[group]=dict(counts)
    out["medianMs"]=round(median(times),2)
    s,r,c=out["speech"],out["regression"],out["preservation"]
    g=out["grammar"]
    out["utility"]=(r["fixed"]+s["fixed"]+g["fixed"]-4*(r["damaged"]+s["damaged"]+g["damaged"])
                    -r["worsened"]-s["worsened"]-g["worsened"]-10*c["damaged"])
    return out,misses


def compare(release, work, report):
    history=json.loads((release/"challenge.json").read_text("utf8"))["rows"]
    clips=json.loads((work/"spoken.json").read_text("utf8"))
    speech=[dict(input=r["draft"],expected=[r["target"]]) for r in clips]
    checks=[dict(input=x,expected=[x]) for x in safety_cases()]
    if (len(history),len(speech),len(checks))!=(162,192,340):
        raise ValueError("Development data incomplete")
    scores={}
    variants=["0.2","balanced","precision","coverage","context","fluency"]
    variants.extend(p.name.removeprefix("model-") for p in sorted(work.glob("model-blend*")))
    for name in variants:
        model=previous(release/"model") if name=="0.2" else Editor(work/("model-"+name))
        model.polish("听写测试。")
        scores[name],miss=evaluate(model.polish,history,speech,checks)
        (work/(name+"-miss.json")).write_text(json.dumps(miss,ensure_ascii=False),"utf8")
        print(name,scores[name]["utility"],[scores[name][k]["passCount"] for k in
              ("regression","speech","preservation","grammar")],flush=True)
    report.write_text(json.dumps(scores,indent=2),"utf8")


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    for field in ("release","work","report"):
        parser.add_argument(field,type=Path)
    compare(**vars(parser.parse_args()))
