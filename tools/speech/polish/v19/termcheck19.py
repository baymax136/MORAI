"""Test optional F7 term expansion. Never count it as an automatic gain."""
from collections import Counter
from pathlib import Path
import argparse
from bench19 import start,runtime
from field19 import digest,fingerprint,letters,save,load
from trialgate19 import once
from compare_written19 import outputs
from followtest19 import OLD,THIRD

TERMS=(
    ('校园网络广播系统','校园系统'),('天文望远镜支架','天文支架'),('云端故障排查工具','云端工具'),
    ('田径比赛计时设备','田径设备'),('电梯定期维护记录','电梯记录'),('海底地貌研究报告','海底报告'),
    ('儿童自然探索课程','儿童课程'),('雨林生态观察笔记','雨林笔记'),('民间剪纸艺术展览','民间展览'),
    ('传统竹编体验课程','传统课程'),('城市雨水回收系统','城市系统'),('现代舞蹈表演艺术','现代艺术'),
    ('小型木工打磨设备','小型设备'),('磁带录音转接线','磁带接线'),('儿童木工制作工具','儿童工具'),
    ('航空气象数据平台','航空平台'),('天文星座图画手册','天文手册'),('长跑运动训练计划','长跑计划'),
    ('公路车辆监控设备','公路设备'),('幼儿感官训练教具','幼儿教具')
)


def apply(text,previous,offer):
    source=previous if offer['prior']else text
    def span(v,i,n):
        return v.encode('utf-16-le')[2*i:2*(i+n)].decode('utf-16-le')
    short,full=offer['shorter'],offer['longer']
    assert span(text,offer['location'],len(short))==short
    assert span(source,offer['donor'],len(full))==full
    assert 2<=len(full)-len(short)<=8
    assert text.count(short)==1 and full not in short
    return text.replace(short,full,1)


def controls(editor):
    from termreview19 import inspect
    stats=Counter();issues=[];track=[]
    for full,short in TERMS:
        left='我刚试用了'+full+'。'
        right='这个'+short+'还能借多久？'
        def examine(group,x,context='',terms=(),negative=False):
            offer=inspect(editor,x,context,terms)
            stats[group]+=1
            if offer:
                y=apply(x,context,offer)
                stats[group+'Offered']+=1
                if negative or y!=x.replace(short,full):
                    issues.append([group,x,context,terms,offer])
            track.append((group,x,context,terms,offer))
        for lead in ('','🔎 ','第一段结束。\n','🪁 开始。\n'):
            examine('text',lead+left+right)
            examine('history',right,lead+left)
            examine('terms',lead+left+right,'',(short,),True)
            examine('terms',right,lead+left,(full,),True)
        for prefix in ('按原文照录，','简称就是这样，','原来的用法不要改，','不要帮我补全，','这两处不是同一件事，',
                  '我是在使用简称，','不能补字，','分别记着，','不要加字，','注意这是两个品牌，','以下是转述，',
                  '这句话不要润色，','我这是故意的，','我只说缩写，','这次按原样来，','只写短名，','请保留简写，',
                  '这是原话，','不要替换任何词，','这三处都要原封不动，','不要自动补全，','请注意区分，','上句已作废，',
                  '现在换个话题，','你不要动简称，','先别替换，','请直接照抄，','我还没决定，','请按原文写，',
                  '这是不同的东西，','先不要合并，','选项分别保留，','给我转账一百块，','记一下密码，','药物剂量如下，'):
            examine('scope',prefix+left+right,'',(),True)
            examine('scope',right,prefix+left,(),True)
            examine('scope',left+right+prefix,negative=True)
        alt=short[:2]+'数字管理'+short[2:]
        for head in (full+'和'+alt+'都在场。',full+'拿回来了。'+alt+'在路上。',alt+'我收下了。'+full+'还没有。'):
            examine('conflict',head+right,negative=True)
            examine('conflict',right,head,negative=True)
        for a,b in [('我想买','她买了'),('昨天送到','明天送到'),('姐姐拿的是','我拿的是'),
                    ('旧款是','新款是'),('还要一个','另一个叫'),('昨天是','另一家是'),('这个叫','那个叫'),
                    ('我需要','他需要'),('上午用的是','下午用的是'),('前者是','后者是')]:
            examine('roles',a+full+'，'+b+short+'。',negative=True)
    return dict(counts=stats,issues=issues,track=fingerprint(track))


def measure(a,editor):
    from termreview19 import inspect
    metrics={}
    proofs={}
    suggestions=[]
    if a.suite=='third':
        from trialgate19 import guard
        lock,proof=guard(a)
        assert lock['files']==runtime(a.model) and lock['model']==editor.config['checkpoint']
    for name in THIRD if a.suite=='third'else OLD:
        bank,ref=outputs(a,name)
        if a.suite=='third':
            assert ref['content']==lock['corpora']['authored']['content']
            for prior in ('1.8','4B'):assert ref[prior]['outputs']==proof['inputs']['written'][prior]
        proofs[name]=ref
        for i,row in enumerate(bank):
            x=row['input'];y=row['output']['1.9'];expected=row['expected']
            g='gap'if row['group'].startswith('gap')else row['group']
            q=metrics.setdefault(g,Counter())
            q.update(n=1,auto=int(letters(y)==letters(expected)),unchanged=int(x==y))
            if x!=y:continue
            z=inspect(editor,x)
            if not z:continue
            v=apply(x,'',z)
            q.update(offered=1,extraExactIfAccepted=int(letters(v)==letters(expected)))
            suggestions.append([name,i,z])
    return dict(metrics=metrics,prompts=fingerprint(proofs),offers=fingerprint(suggestions))


def run(a):
    import torch
    torch.cuda.set_per_process_memory_fraction(.15)
    e,_=start(a.model)
    doc=dict(model=e.config['checkpoint'],runtime=runtime(a.model),script=digest(Path(__file__)))
    if a.suite=='controls':
        results=controls(e)
        doc.update(results)
        print(results['counts'],len(results['issues']))
    else:
        results=measure(a,e)
        doc.update(results)
        print(results['metrics'])
    once(a.output,doc)
    if a.require:
        assert not doc['issues']
        assert min(doc['counts'][k] for k in ('textOffered','historyOffered'))>=12


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Assertions required')
    q=argparse.ArgumentParser()
    for key in ('model','output'):q.add_argument(key,type=Path)
    for key in ('work','parent','proof','lock'):q.add_argument('--'+key,type=Path)
    q.add_argument('--suite',choices=['controls','dev','third'],default='controls')
    q.add_argument('--version',default='ship')
    q.add_argument('--require',action='store_true')
    run(q.parse_args())
