"""Post-freeze contrastive probe. Two sentences share a spelling but not its intended use."""
from argparse import Namespace
from hashlib import sha256
from pathlib import Path
import json,sys

from bench12 import Previous,metrics,key,read,sayit,letters
from twelfth import Editor
from lexicon12 import ENTRIES

# source|intended|damaged utterance|unchanged utterance. No input IDs are used by inference.
PROBES="""
日记|日志|系统提示错误，请查一下昨晚的运行日记。|我把昨晚做的梦写到了日记本里。
链接|连接|切换热点后无线链接自动恢复了。|这篇文章里有个指向旧站的链接。
服务区|服务器|搬到新机房以后服务区的磁盘还够用吗？|长途车经过服务区时要不要休息一下？
超市|超时|网关提示请求超市，请稍后再试。|她回家会经过小区对面的超市。
案件|按键|这把键盘最左边的案件不灵了。|警方已经调查过这起案件。
地质|地址|请在收件人下面填写邮寄地质。|他去西部做了两年地质勘探。
反应|反映|请向学校反应一下食堂收费的问题。|听完这个消息后她有什么反应？
反映|反应|他对这种花粉的过敏反映很强。|这幅画反映了小城的冬日生活。
公司|公式|算圆面积的数学公司还记得吗？|这家公司负责生产教学用具。
进城|进程|这个后台进城占用了太多内存。|我们赶上最早一班车进城。
步数|部署|容器镜像拉取完成，可以开始步数服务了。|手表上的步数和手机不一致。
截止|截至|截止目前，调查组共计收到了多少回复？|这个活动的报名截止日期定了吗？
权力|权利|每位消费者都有维护自身合法权力的渠道。|他没有权力更改已经生效的规定。
预定|预订|下周的火车票可以提前预定吗？|探测器按计划进入预定轨道。
同事|重试|请确认失败后的同事次数和间隔。|同行的几位同事打算留下来。
借口|接口|系统升级后旧借口还能返回原来的参数吗？|他找了个借口提前离开了会场。
期中|其中|果园里有梨树和桃树，期中梨树更多。|小孩子快要参加期中考试了。
带领|代领|今天我帮姐姐带领快递包裹。|他带领我们穿过峡谷。
油画|优化|这段查询还有性能油画的空间。|他准备把这幅油画送给老师。
一件|意见|关于这个议题，大家还有什么一件？|门口的衣架上挂着一件外套。
功课|攻克|团队终于功课了那道难题。|小朋友做完功课就睡觉了。
工人|公认|这是大家工人的好办法。|几位工人正在检修机器。
治病|致病|这种细菌的治病机制还不清楚。|医生给病人治病需要时间。
河流|合流|这两股水在村口河流。|一条河流穿过山谷。
心里|心理|她学的是儿童心里学。|我把这件事一直放在心里。
声明|生命|我们每个人都应该珍惜声明。|会议结束后发布了联合声明。
形式|形势|目前的就业形式依然很严峻。|报告可以采用表格的形式。
心愿|新院|医院心愿区投入使用了。|她的心愿终于实现了。
休息|修习|他跟随老师休息古琴多年。|开车累了就停车休息。
优点|有点|我今天优点累，想早点休息。|这个办法的优点是什么？
邮箱|油箱|汽车的邮箱还剩多少汽油？|我把原件发到了你的邮箱。
在建|再见|临别前他挥手说了声在建。|我们参观了附近的在建项目。
""".strip()


def run(work,prev,root,binpath,say):
    labels={(x.source,x.target) for x in ENTRIES}
    vocab=read(root/'model/vocab.json')
    labels.update((x,z) for z,xs in vocab['contextTerms'].items() for x in xs)
    corpus={h for stage in ('language','audio','context','focus','lexical') for group in
            read(work/(stage+'-hashes.json')).values() for h in group}
    data=[]
    for i,row in enumerate(PROBES.splitlines()):
        src,dst,bad,good=row.split('|')
        assert src!=dst and bad.count(src)==1 and src in good,(src,dst)
        known=(src,dst) in labels
        for damaged,x in [(True,bad),(False,good)]:
            target=x.replace(src,dst) if damaged else x
            assert all(sha256(letters(t).encode()).hexdigest() not in corpus for t in (x,target))
            data.append(dict(pair=i+1,input=x,expected=target,known=known,repair=damaged))
    assert len(data)==64
    drafts={str(i):r['input'] for i,r in enumerate(data)}
    args=Namespace(bin=binpath,sayit=say,repeat=1,score_empty=True)
    a,worker=sayit(args,'4B',drafts)
    b,control=sayit(args,'4B',drafts,target_lang='中文')
    assert worker['gpu'] and control['gpu']
    editors={'1.1':Previous(prev/'model'),'1.2':Editor(root/'model')}
    ref=read(root/'training.json')
    assert editors['1.2'].config['checkpoint']==ref[ref['selected']]['sha256']
    for i,r in enumerate(data):
        r['output']={k:e.polish(r['input']) for k,e in editors.items()}
        r['output'].update({'4B':a[str(i)]['text'],'4B-zh':b[str(i)]['text']})
        r['exact']={k:key(v)==key(r['expected']) for k,v in r['output'].items()}
    groups={}
    for known in (True,False):
        group='covered' if known else 'unlisted'
        samples=[r for r in data if r['known']==known]
        summary={}
        for k in samples[0]['output']:
            items=[r['exact'][k] for r in samples]
            summary[k]=dict(n=len(items)//2,repair=sum(items[::2]),keep=sum(items[1::2]),
                            both=sum(l and r for l,r in zip(items[::2],items[1::2])))
        groups[group]=summary
    print(groups)
    (root/'transfer.json').write_text(json.dumps(dict(summary=groups,rows=data,model=ref[ref['selected']]['sha256'],
          worker=worker),ensure_ascii=False,indent=2),'utf8')


if __name__=='__main__':
    run(*map(Path,sys.argv[1:]))
