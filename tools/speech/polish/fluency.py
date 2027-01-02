"""Optional short fine-tune for contextual particles and casual false starts."""
import argparse
import json
import math
from pathlib import Path
import random
import time

import torch
from torch.nn import functional as F
from safetensors.torch import load_file,save_file

from codec import MARKS, DELETE
from contextual import phrases
from focus import clean,edits
from network import Polish
from refit import sha,assess
from train import dataset,distinct_rows,fetch

SEED=71589
SIZE=28000
FORMS=[
 ("的","产品 应用 服务器 消息 页面 程序 用户 客户 我的手机 你们团队 新版本 这个项目 他们家 审核组 设备 录音 麦克风 账号 网站 网络 计划 文档 系统 文件夹 电脑 视频 硬件 今天 昨天 我们 他们 这次 团队 当前 公司 默认",
  "需求 配置 标题 颜色 反馈 价格 进度 状态 功能 版本 场景 内容 使用情况 提示 结果 效果 质量 说明书 部署方案 负责人 数据 资料 部署记录 说明 历史记录 位置 识别速度 成员 设置 界面 录音 依赖 稳定性 意见 工作 后续 通知 网络 会议"),
 ("地","快速 认真 轻轻 清楚 完整 准确 明确 自动 顺利 逐步 尽快 耐心 慢慢 自然 尽量准确 小心 仔细 积极 及时 深入 详细 清晰 安静",
  "处理下去 运行起来 看一遍 解释一下 识别出来 记录下来 告诉大家 进行检查 听别人说话 说清楚 说出来 转发给我 理解 解决问题 测试一下 重复一遍 完成任务 表达意思 接着说 跟进一下 保存下来 分析原因"),
 ("得","写 做 说 读 看 听 响应 跑 走 处理 解释 执行 加载 记 讲 打印 翻译 安排 计划 拍摄 整理 开发 完成 计算",
  "很快 太慢了 挺好 非常好 不错 太多了 真好 很清楚 还可以 不够好 很顺利 不太准确 相当不错 非常清楚 比以前好 这么快 有些慢 特别认真 差不多了 不够详细 多快 怎么样"),
 ("得","咱们 他们 我 你 我们 大家 小组 公司 现场的人 客户 负责人 你们 这次我 明天我 下午大家 下一步我们 所有成员",
  "赶快回去 早点过去 赶紧确认 先看看 先检查一下 再想想 赶快处理 提前出发 马上回去 回去一趟 先等一下 再商量一下 先改好 再确认一遍 尽快解决 马上做决定 赶快出门 先保存 先登录"),
]
REPEAT = [
    "我的意思是 我想说 我觉得 我想知道 我需要 我们还要 我打算 我正在考虑 我现在想 我比较关心 我想问一下 我建议 我希望 我准备 让我们 请大家 请各位 请问 请帮我 麻烦你们 方便的话 请你先",
    "这样一来 一般情况下 有时候 大部分时候 我在想 那个问题 既然这样 接着我们 首先我们 出门之后 打开以后 等待一会儿 现在开始 接下来 接下来的话 刚才我问的是 你们说的 之所以 考虑到这一点",
]
MODALITIES=[
    "别动 千万不要 千万小心 不行 不可以 慢点 别着急 别提交 别删除 不要动 不要点 不要停 认真看 走吧 谢谢各位 快一点 注意安全 当然可以 重要 真的 很好 漂亮",
    "收到了 马上就到 明白了 加油 大家小心 不着急 小心点 有人在吗 等一等 听我说 不要发 暂停 暂停一下 别说了 保持安静 辛苦了 冷静点 可以 走走走",
]


def generate(path,seed=SEED,count=SIZE,dev=False):
    rng=random.Random(seed)
    pick=rng.choice
    plain=sorted({l.split("\t")[2].strip() for l in Path(path).read_text("utf8").splitlines() if l.count("\t")>=3})
    plain=[s for s in plain if 12<=len(s)<=64]
    for _ in range(count):
        row=[]
        for i in range(pick([1,1,2,2,3])):
            mode=rng.random()
            if mode<.4:
                correct,left,right=pick(FORMS)
                bad=pick([c for c in "的地得" if c!=correct]) if rng.random()<.55 else correct
                prefix=pick(["","他昨天说","刚才提到","首先，","你听，","另外，","我们的要求是","需要","现在","上一次","还有一个想法，"])+pick(left.split())
                suffix=pick(right.split())+pick(["。","。","，其他的先不动。","，你怎么看？","，我想听一下你的意见。","就行了。"])
                row.extend(edits(prefix+bad+suffix,prefix+correct+suffix))
            elif mode<.64:
                text=pick(plain)
                if rng.random()<.22:
                    k=text.find("的")
                    if k>0:
                        row.extend(edits(text[:k]+pick("地得")+text[k+1:],text))
                        continue
                row.extend(clean(text))
            elif mode<.85:
                x=pick(pick(REPEAT).split())
                behind=pick(["听听会议的主要内容。","调整好这几个参数。","还有什么问题要解决。","再过来一趟。","事情到底怎么样了？","你这边能不能给个回复？","大家先不要提交。","我们是不是应该暂停一下？"])
                sep=pick(["，","","。","，"])
                cut=x+sep
                row.extend([[w,m,DELETE,""] for w,m,*_ in clean(cut)])
                row.extend(clean(x+pick(["","，",""])+behind))
            else:
                x=pick(pick(MODALITIES).split())
                row.extend(clean(pick(["","他说，","再强调一次，","大家都说，"])+x+pick(["，","。","！"])+x+pick(["！","。","，我知道了。"])))
        if len(row)<=144:
            yield row
    yield from phrases(path,seed+18,count//2,dev)


def train(base,parent,out):
    start=time.monotonic()
    fetch(base,False,True)
    torch.manual_seed(SEED)
    torch.set_num_threads(4)
    rng=random.Random(SEED)
    meta=json.loads((parent/"training.json").read_text("utf8"))
    spec=json.loads((parent/"vocab.json").read_text("utf8"))
    for name,digest in meta["recipe"].items():
        if sha(Path(__file__).with_name(name),True)!=digest:
            raise ValueError("Source mismatch")
    if "contextual" not in meta:
        raise ValueError("Use context checkpoint")
    out.mkdir(exist_ok=False,parents=True)
    seen=set()
    dev=list(distinct_rows(generate(base/"dev.tsv",44052,1600,True),seen))
    rows=list(distinct_rows(generate(base/"train.tsv"),seen))
    old=spec["actions"]
    spec["actions"]=old+sorted({t[2] for r in rows for t in r}-set(old))
    tags={k:i for i,k in enumerate(spec["actions"])}
    v=spec["vocab"]
    trainset,valid=[dataset(data,v,tags) for data in [rows,dev]]
    net=Polish.restore(load_file(str(parent/"best.safetensors")),v,len(tags),len(old)).cuda()
    net.words.requires_grad_(False)
    encoder=[p for name,p in net.named_parameters() if name.startswith(("layers.","bias","final"))]
    head=[p for name,p in net.named_parameters() if name.startswith(("decode.","observed.","local.","context.","boundary."))]
    opt=torch.optim.AdamW([dict(params=encoder,lr=6e-6),dict(params=head,lr=.000125)],fused=True,weight_decay=.005)
    weights=torch.tensor([1.,1.4]+[2.8]*(len(tags)-2),device="cuda")
    buckets={}
    for i,row in enumerate(rows):
        buckets.setdefault(math.ceil(len(row)/16)*16,[]).append(i)
    meta["recipe"]["fluency.py"]=sha(Path(__file__),True)
    stats=dict(seed=SEED,batch=80,train=len(rows),dev=len(dev),trace=[],inputSHA256=sha(parent/"best.safetensors"))
    meta.update(fluency=stats, actions=len(tags),weights=sum(p.numel() for p in net.parameters()),
                tuned=sum(p.numel() for p in net.parameters() if p.requires_grad))
    (out/"vocab.json").write_text(json.dumps(spec,ensure_ascii=False,separators=(",",":")),"utf8")
    print(meta["device"],"fluency",len(rows),len(dev),len(tags),flush=True)
    best=-1e6
    for epoch in range(1,5):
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
        result=assess(net,valid,len(tags),80)
        score=.45*result["editF1"]+.25*result["fixExact"]+.30*result["cleanExact"]-5*result["copyError"]
        result.update(epoch=epoch,score=score,seconds=round(time.monotonic()-start,2))
        stats["trace"].append(result)
        print(json.dumps(result),flush=True)
        if score>best:
            best=score
            stats["bestEpoch"]=epoch
            save_file({k:v.contiguous() for k,v in net.state_dict().items()},str(out/"best.safetensors"))
        stats["peakBytes"]=torch.cuda.max_memory_allocated()
        (out/"training.json").write_text(json.dumps(meta,indent=2),"utf8")


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    for key in ("base","parent","out"):
        parser.add_argument(key,type=Path)
    train(**vars(parser.parse_args()))
