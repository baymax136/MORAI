"""Guard a repeated spelling in paired and continuous dictation.

These are generated cases, with repeated stems and deliberate homophones.
Use as development checks only. Some rare spellings are fictional names.
"""
from collections import Counter
from pathlib import Path
import argparse
from field19 import save,digest,fingerprint
from bench19 import start,runtime

SPACE='先稍微等一等。前面负责装卸的师傅去了停车场，桌子上有半杯水。我刚出去接过电话，进来记得带上门。'
PAIRS=(
 ('电动自行车','电动自型车'),('历史博物馆','历史博务馆'),('活动策划书','活动策画书'),
 ('激光打印机','激光答印机'),('汽车零配件','汽车另配件'),
 ('太阳能电池板','太阳能电迟板'),('电路板维修','电路板维休'),('交通信号灯','交通信耗灯'),
 ('运动训练营','运动训炼营'),('语音识别系统','语音识别戏统'),('公共自行车','公共自型车'),
 ('植物种植技术','植物种直技术'),('大型运输车','大型运树车'),('航空发动机','航空发冻机'),
 ('无障碍通道','无障爱通道'),('呼吸防护面罩','呼吸防户面罩'),('新风净化器','新风境化器'),
 ('塑料袋','塑料带'),('煤气罐','煤器罐'),('百叶窗','百夜窗'),('棉花糖','棉花堂'),
 ('收音机','收因机'),('喷雾器','喷物器'),('气象站','气像站'))
VALID=(('艺术形式','艺术形势'),('商务经理','商务经历'),('分子结构','分子解构'),
       ('资源配置','资源配制'),('功能测试','功能测式'),('发货期','发货单'),('电子邮箱','电子油箱'),
       ('材料采购','材料采够'),('新闻报道','新闻报到'),('电力线路','电力限路'))
NAMES=(('蒋静文','蒋敬文'),('宋清华','宋青华'),('孙丽萍','孙莉萍'),('张国林','张国琳'),
       ('周一凡','周伊凡'),('吴晓川','吴小川'),('姜玉婷','姜雨婷'),('马建军','马健军'),
       ('黄文杰','黄闻杰'),('风铃巷','风林巷'),('幸福街','杏福街'),('紫云村','紫芸村'))


def cases():
    for a,b in PAIRS:
        pri='刚才我们讨论了'+a+'。'
        t='我想看一下'+b+'。'
        for mid in ('请保留接下来的写法。','另起一段，这跟上面无关。','先前的口误，后面的才是原名。',
                    '下面是电话录音的原话。','他用的是另一个笔名。','这个例子专门讲同音字。',
                    '后面只做听写。','别改后面那几个字。','还有个项目也在筹备。','接下来换个话题。',
                    '以下是我当时写错的。','那不是同一种东西。'):
            yield 'history',pri+mid,t,None
        for u in ('我只报一次，'+t,'原稿上写着'+b+'。','这个商标叫'+b+'。',
                  '收货人是'+b+'。','我故意写成'+b+'，用来做例子。','“'+b+'”这几个字很怪。',
                  '这两个字的位置不一样，'+t,'我喜欢这本书，书名是'+b+'。'):
            yield 'current',pri,u,None
        yield 'explicit',pri,t,b
        yield 'competing',pri+'再看看'+b+'的材料。',t,None
        yield 'existing',pri,t.replace(b,a),None
    for a,b in NAMES:
        yield 'names',a+'今天来过。',b+'也在这儿。',None
        yield 'names','名单上写着'+a+'。','请联系'+b+'。',None
        yield 'names','我刚才见到的是'+a+'。','你提到的那位是'+b+'。',None
    for a,b in VALID:
        yield 'contrast','我先说一下'+a+'。','现在我们换个话题，聊聊'+b+'。',None
        yield 'contrast','申请单上写的是'+a+'。','原本写的是'+b+'。',None


def samples():
    for label,prior,t,word in cases():
        for mode,hist,body in (('near',prior,t),('far',prior+SPACE,t),('paragraph','',prior+SPACE+t)):
            yield label,mode,hist,body,word


def run(root,out,require):
    data=list(samples())
    e,_=start(root)
    counts=Counter()
    failed=[]
    for i,(label,mode,ctx,text,word)in enumerate(data):
        z,tr=e.analyze(text,context=ctx,terms=[word]if word else None)
        if any(v and 'fallback'in k.lower() for k,v in tr.items()):raise RuntimeError('Inference unavailable')
        counts[label]+=1
        if z!=text:failed.append(dict(i=i,label=label,mode=mode,prior=ctx,text=text,out=z,trace=tr))
        if (i+1)%250==0:print(i+1,len(failed),flush=True)
    report=dict(checkpoint=e.config['checkpoint'],runtime=runtime(root),policy=digest(Path(__file__)),
                cases=fingerprint(data),groups=counts,n=len(data),altered=len(failed),issues=failed)
    save(out,report)
    print(len(data),len(failed),Counter((x['mode'],x['label']) for x in failed))
    if require and failed:raise RuntimeError('Unexpected edits')


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Checks required')
    p=argparse.ArgumentParser()
    p.add_argument('root',type=Path)
    p.add_argument('out',type=Path)
    p.add_argument('--require',action='store_true')
    a=p.parse_args()
    run(a.root,a.out,a.require)
