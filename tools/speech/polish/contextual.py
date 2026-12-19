"""A fixed-domain adaptation stage. Mix short and long contexts without replaying any evaluation text."""
import argparse
import hashlib
import json
import math
from pathlib import Path
import random
import time

import torch
from torch.nn import functional as F
from safetensors.torch import load_file,save_file

from codec import MARKS, DELETE
from focus import edits,clean
from network import Polish
from practice import generate, REPAIRS
from refit import assess,sha
from train import distinct_rows,dataset,fetch

SEED = 46097
COUNT = 37000
# Each slot is inferred from grammatical context; there is no fixed value or test script.
OPTIONS = {
    "重试": "重置 从时 同时 重是 重拾 重事 重新 从事 重视 同事 虫是 充实 红视".split(),
    "最大": "嘴大 最打 最达 越大".split(),
    "服务器": "服务区 服务期 服务其 服物器".split(),
    "超时": "超市 超十 抄时".split(),
    "接口": "借口 界口 接扣".split(),
    "连接": "链接 连结 联接".split(),
    "配置": "配制 配至 佩置".split(),
    "权限": "全线 权线 全县 全限".split(),
    "日志": "日记 日治 日制 日质".split(),
    "间隔": "间各 间格 间革".split(),
    "按钮": "按扭 按纽 暗钮".split(),
    "识别": "时别 十别 识遍".split(),
    "输入": "输人 输如".split(),
    "发送": "发宋 法送 发松 发颂".split(),
    "语音": "语因 语言 雨音 羽音".split(),
    "电子版": "电字版 电子板 电子班".split(),
}
OBJECTS=[
 "请检查服务器的端口","有台服务器连不上","三台服务器的内存不够","重启服务器进程",
 "登录服务器以后查看错误日志","当前服务器没有响应","看看这台服务器是否已经断开连接",
 "机房里面的服务器出了点问题","两台服务器需要备份","应用服务器的硬盘快满了",
 "刷新页面后再次重试","检查最大重试次数","调整重试间隔","连接不上的话就再重试一下",
 "设置自动重试次数","下一次重试要等多久","手动重试还是失败了","触发重试的时候弹个提示",
 "把连接超时时间缩短","避免请求超时","还没加载完就出现连接超时","设备连接不太稳定",
 "蓝牙连接一直失败","建立连接之后就不再重试","传输失败请重新建立连接",
 "数据库的配置出了问题","导入配置后重启","主机配置有变化吗","更改配置文件的路径",
 "音频设备有没有录音权限","权限申请弹框怎么没了","申请访问权限","我的账号没有管理员权限",
 "日志现在可以导出了吗","打开日志文件看看","在控制台输出调试日志","程序崩溃日志存在哪里了",
 "测试接口调用的响应时间","传给这个接口的参数","支付接口需要更新","账号只有读取权限",
 "语音识别的速度","手机输入框的位置","输入的内容怎么没有了","上传的语音消息",
 "两端的操作按钮","点击发送按钮之后什么也没发生","按钮的形状","发送按钮的配色","输入框的宽度",
 "识别的时候不要中断","语音输入速度怎么样","按钮的高度要不要改","识别语音之后先校对",
 "调节最大并发数","不允许超过最大长度","是否启用自动重试","统计重试成功率",
 "这份文件的电子版","把电子版再给我看一遍","离线语音输入","需要重新识别一遍",
]
VALUE_PATTERNS={
 "最大重试次数":"次", "重试间隔":"毫秒", "最大连接数":"个", "最大请求数":"个",
 "重试次数":"次","自动重试间隔":"秒","连接超时":"秒","请求超时时间":"秒",
 "数据传输间隔":"秒","最大等待时间":"分钟","最大延迟":"毫秒","连接超时时间":"秒",
 "刷新间隔":"毫秒","服务器端口":"","按钮高度":"像素","输入框宽度":"像素","最大文件大小":"兆",
}
PREFIX = ["这次","昨天","刚才我说的是","你那边看看","还有一件事，","对了，","你记一下，","另外，","想请教一下，",
          "现在呢，","也就是说，","比较重要的是","下一步，","我刚发现","现在发现","这段代码里面，","目前遇到的问题，",
          "咱们跟客户约定","要注意","先确认","你能帮忙看一下吗？","打开手机以后，","上个月","之前的版本，","重点看一下",
          "新版本里，","刚才忘了说，","记得","大家都在问","我看了一下","等下我想","有时候",""]
END = ["。","，可以吗？","，其他地方先别动。","。","，麻烦你核对一下。","，刚才忘了问。","，暂时不要改。","，这样行不行？","。"]
NATIVE = [
 "车开到服务区以后我们去吃点东西","服务区离县城还有一段路","他们提到服务区的休息室很大",
 "客服说还在服务期之内","收费服务期从明天开始","还有一周就到服务期了","今天收到延长服务期的通知",
 "我们可以同时进行多个操作","能不能同时打开两个窗口","以前是两个人同时值班","需要同时设置两个时间",
 "两个任务同时执行也没事","同时支持桌面和手机","同时还要清理缓存","这个程序同时启动了好几个进程",
 "同事给我发了一条消息","我的同事还在等","和同事一起吃饭","同事之间需要互相帮助","没有同时操作",
 "手机需要重新配对","重新添加用户","需要重新申请权限","忘记密码再重置","请先重置密码再登录",
 "我希望大家重视这个问题","非常重视安全检查","越大越不方便","屏幕越大越清晰","压力越大反而越慢",
 "间隔越大重试频率就越低","重试次数越大等待时间越长","不能认为内存越大越好","他从事信息技术行业",
 "有个链接已经打不开了","把文章链接发送给客户","浏览器打开链接的时候先询问","登录链接还有两分钟过期",
 "买完东西再去超市","超市里有电子秤","重置设备以后密码也变了","设备异常先重置一下",
 "高速公路将全线开放","我们要配制消毒水","他的日记记录了很多事情","这个借口不太可信",
 "别删除我的照片","之前没说要提交","请不要执行操作","你有没有收到通知","你说得不对，这个不能改",
 "我没有说要重新安装","这个版本不用更新","请把两个选项都留着","说错了话可以道歉","他想知道现在的地址对不对",
 "重要的事情要一遍一遍地说","千万别点，千万别点","等一下，等一下","对，这是我的意思",
]
# Generic dialogue and restart forms. Negative samples include emphasis and parallel attributes.
def revision(rng):
    pick=rng.choice
    subject,verbs,options=pick(REPAIRS)
    first,second=rng.sample(options.split(),2)
    v=pick(verbs.split())
    left=pick(["","我想","麻烦","请","下次","能不能把","还是","先把"])+pick(subject.split("/"))+v
    if rng.random()<.2:
        return clean(left+first+pick(["，还有","，然后再"+v,"，那一个"+v,"，或者"+v,"，另一个"+v])+second+"。")
    sep=pick(["，","。","","，"])
    cue=pick(["不对","说错了","口误","我说错了","不对不对","应该是","等一下还是","哦不","我是说","改一下"])
    if rng.random()<.44:
        region=left+first+sep+cue+sep
        return [[x,m,DELETE,""] for x,m,*_ in clean(region)]+clean(left+second+pick(END))
    region=first+sep+cue+sep+pick(["",v,v,v,"改为","改成","是"])
    return clean(left)+[[x,m,DELETE,""] for x,m,*_ in clean(region)]+clean(second+pick(END))


def phrases(path,seed=SEED,count=COUNT,dev=False):
    rng=random.Random(seed)
    pick,coin=rng.choice,rng.random
    source=sorted({s.split("\t")[2].strip() for s in Path(path).read_text("utf8").splitlines() if s.count("\t")>=3})
    source=[s for s in source if 10<len(s)<42]
    for _ in range(count):
        rows=[]
        times=pick([1,2,2,3,4,4,5])
        for i in range(times):
            mode=coin()
            if mode<.16:
                frame=clean(pick(NATIVE)+pick(END))
            elif mode<.28:
                frame=revision(rng)
            elif mode<.40:
                frame=clean(pick(source))
            else:
                if mode<.70:
                    slot=pick(list(VALUE_PATTERNS))
                    metric=pick([str(rng.randint(2,999)),str(rng.randint(1000,62000)),pick(["两","三","二十","十六","四十","一百","六十","八十五","十八","五百","三十六","一千","三百"])])
                    text=pick(["","首选的","这个","计划的","他的","网络","当前的","本地的"])+slot+pick(["改成","是","大约","变为","最长","目前设置为","改到","为","调到","现在是","默认是","不要超过","最多","可以达到"])+metric+VALUE_PATTERNS[slot]
                else:
                    text=pick(OBJECTS)
                target=pick(PREFIX)+text+pick(END)
                src=target
                for key,opts in OPTIONS.items():
                    if key in src and coin()<.56:
                        src=src.replace(key,pick(opts),1)
                frame=edits(src,target)
            if rows and coin()<.36:
                frame=clean(pick(["还有，","然后，","对，","最后，","下面这个问题，","关于这一点，","再说一下，","另外我想问，"]))+frame
                if rows[-1][-1] in ("。","！","？"):
                    rows[-1][-1]+="\n"
            rows.extend(frame)
        if 2<=len(rows)<=144:
            rate=pick([0,0,.03,.1,.3,.85,1])
            for x in rows:
                if coin()<rate:
                    x[1]=""
            yield rows
    yield from generate(path,seed+11,count//2,dev)


def train(base,initial,out):
    t0=time.monotonic()
    fetch(base,False,True)
    rng=random.Random(SEED)
    torch.manual_seed(SEED)
    torch.set_num_threads(4)
    meta=json.loads((initial/"training.json").read_text("utf8"))
    spec=json.loads((initial/"vocab.json").read_text("utf8"))
    if meta["preset"]!="coverage" or meta["release"]!="0.3":
        raise ValueError("Use the coverage checkpoint")
    for name,digest in meta["recipe"].items():
        if sha(Path(__file__).with_name(name),True)!=digest:
            raise ValueError("Source mismatch")
    out.mkdir(exist_ok=False,parents=True)
    vocab=spec["vocab"]
    seen=set()
    val=list(distinct_rows(phrases(base/"dev.tsv",61028,1900,True),seen))
    train_rows=list(distinct_rows(phrases(base/"train.tsv"),seen))
    tags={k:i for i,k in enumerate(spec["actions"])}
    if any(t[2] not in tags for r in train_rows for t in r):
        raise ValueError("Missing action")
    trainset,dev=[dataset(rows,vocab,tags) for rows in (train_rows,val)]
    net=Polish.restore(load_file(str(initial/"best.safetensors")),vocab,len(tags)).cuda()
    net.words.requires_grad_(False)
    opt=torch.optim.AdamW([p for p in net.parameters() if p.requires_grad],lr=9e-6,fused=True,weight_decay=.005)
    weights=torch.tensor([1.,1.6]+[3.6]*(len(tags)-2),device="cuda")
    buckets={}
    for i,row in enumerate(train_rows):
        buckets.setdefault(math.ceil(len(row)/16)*16,[]).append(i)
    meta["recipe"]["contextual.py"]=sha(Path(__file__),True)
    stats=dict(seed=SEED,batch=80,train=len(train_rows),dev=len(dev),trace=[],inputSHA256=sha(initial/"best.safetensors"))
    meta["contextual"]=stats
    (out/"vocab.json").write_bytes((initial/"vocab.json").read_bytes())
    print(meta["device"],"context",len(train_rows),len(dev),flush=True)
    best=-1e6
    for epoch in range(5):
        if epoch:
            net.train()
            schedule=[]
            for length,group in buckets.items():
                rng.shuffle(group)
                schedule.extend((length,group[i:i+80]) for i in range(0,len(group),80))
            rng.shuffle(schedule)
            for width,indices in schedule:
                x,m,y,z=trainset[indices,:,:width].unbind(1)
                opt.zero_grad(set_to_none=True)
                with torch.autocast("cuda",dtype=torch.bfloat16):
                    a,b=net(x,m).split([len(tags),len(MARKS)],-1)
                    loss=F.cross_entropy(a.flatten(0,1),y.flatten(),weights)+.35*F.cross_entropy(b.flatten(0,1),z.flatten())
                loss.backward()
                torch.nn.utils.clip_grad_norm_(net.parameters(),1.,error_if_nonfinite=True)
                opt.step()
        metrics=assess(net,dev,len(tags),80)
        score=.45*metrics["editF1"]+.3*metrics["fixExact"]+.25*metrics["cleanExact"]-4*metrics["copyError"]
        metrics.update(epoch=epoch, score=score, seconds=round(time.monotonic()-t0,2))
        print(json.dumps(metrics),flush=True)
        stats["trace"].append(metrics)
        if score>best:
            best=score
            stats["bestEpoch"]=epoch
            save_file({k:v.contiguous() for k,v in net.state_dict().items()},str(out/"best.safetensors"))
        stats["peakBytes"]=torch.cuda.max_memory_allocated()
        (out/"training.json").write_text(json.dumps(meta,indent=2),"utf8")


if __name__=="__main__":
    p=argparse.ArgumentParser()
    for field in ("base","initial","out"):
        p.add_argument(field,type=Path)
    train(**vars(p.parse_args()))
