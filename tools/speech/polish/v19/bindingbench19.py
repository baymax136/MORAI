"""Authored development probes for a role-specific referent, with intact controls.

Reverse assignment, requested role and order independently. Only compare the
same complete surface input across workers. Separate prior-turn results are
a diagnostic for the 1.8 and 1.9 APIs. These rows never train a head.
"""
from pathlib import Path
from collections import Counter
import argparse
from field19 import load,save,letters,digest,fingerprint

# Shared prefix, three distinct modifiers and shared suffix.
TOPICS=(
    ('园区','访客 物流 能耗','记录系统'),
    ('云端','指标 日志 账单','采集平台'),
    ('车间','设备 物料 工单','管理平台'),
    ('文档','版本 格式 内容','检查工具'),
    ('地铁','客流 轨道 环境','监测系统'),
    ('会场','照明 音响 温度','控制面板'),
    ('工程','变更 交付 验收','登记系统'),
    ('气象','雷达 卫星 观测','资料中心'),
    ('图书','借阅 采购 分类','查询系统'),
    ('校园','课件 音频 图片','检索工具'),
    ('海洋','生物 潮汐 水质','分析平台'),
    ('仓库','湿度 温度 空气','检测仪'),
    ('地质','岩层 土壤 矿物','样本库'),
    ('交通','列车 车辆 船舶','调度中心'),
    ('社区','就业 养老 便民','服务中心'),
    ('实训','装配 焊接 维修','操作手册'),
)
ROLES=(
    ('东区','南区','西区'),('研发组','运维组','数据组'),
    ('一车间','二车间','三车间'),('培训部','企划部','技术部'),
    ('北站','东站','西站'),('主厅','副厅','展厅'),
    ('甲组','乙组','丙组'),('沿海地区','内陆地区','高原地区'))
TEMPLATES=('用的是','使用','负责','在用')
PROMPTS=('介绍一下','帮我查一下','请讲讲','请再看一下')
INSERTS=('','设备都放在楼上。','资料刚刚送到。','演示已经准备好了。')


def cases():
    items=[]
    for i,(head,mids,tail)in enumerate(TOPICS):
        keys=ROLES[i%len(ROLES)]
        names=[head+m+tail for m in mids.split()]
        gap=head+tail[1:]
        plain=head+tail
        def add(kind,history,role,term,answer,query=None,expected=-1):
            query=query or PROMPTS[i%4]+role+'的'
            items.append(dict(group=kind,context=history,draft=query+term+'。',
                target=query+answer+'。',anchor=i,expected=expected))
        for k in range(3):
            count=2 if k==0 else 3
            # Three-item rows rotate the mapping. Lists of alternatives
            # are never taken as assignments.
            order=list(range(count))
            shift=1 if k==2 else 0
            if shift:
                order.reverse()
            def line(n,which):
                return keys[n]+TEMPLATES[i%4]+names[which]
            history=('，' if not shift else '。').join(
                line(j,(j+shift)%count)for j in order)+'。'+INSERTS[(i+k)%4]
            for n in range(count):
                role=keys[n]
                chosen=(n+shift)%count
                correct=names[chosen]
                add('restore',history,role,gap,correct,expected=chosen)
                add('generic',history,role,plain,plain)
                add('intact',history,role,correct,correct)
                if k==2:
                    # Another named referent is not permission to replace it.
                    alt=names[(chosen+1)%count]
                    add('other',history,role,alt,alt)
            role=keys[0]
            if k==0:
                add('absent',history,keys[2],gap,gap)
                add('noRole',history,None,gap,gap,'请介绍一下')
                add('renamed',history+'现在双方交换了。',role,gap,gap)
                add('two',history+line(0,2)+'。',role,gap,gap)
                add('quote',history+'下面按原话照录。',role,gap,gap)
                add('conditional','如果'+history,role,gap,gap)
                add('negative',history.replace(TEMPLATES[i%4],'不'+TEMPLATES[i%4],1),role,gap,gap)
                add('alias',history+'这里简称'+gap+'。',role,gap,gap)
                add('addressee',history,None,gap,gap,'请'+role+'介绍一下')
                add('compare',history,None,gap,gap,'请比较两个部门的')
                add('contradiction',history+'刚才我把名称说反了。',role,gap,gap)
                add('earlier','以下是上次的草案。'+history,role,gap,gap)
    assert len(set(r['context']+r['draft']for r in items))==len(items)
    return items


def path(args,arm):
    return args.work/'binding'/((args.version if arm=='1.9' else arm)+'.json')


def observe(args):
    from bench19 import runtime,start
    rows=cases()
    scripts=[row['context']+row['draft'] for row in rows]
    key=fingerprint(rows)
    if args.task=='4B':
        from baseline19 import say
        answers,meta=say(args,scripts)
        result=[dict(full=row['text'])for row in answers]
    else:
        if args.task=='1.9':
            model=args.model
            editor,_=start(model)
        else:
            from baseline19 import load18
            model=args.parent
            editor,_,_=load18(model)
        meta=dict(files=runtime(model),checkpoint=editor.config['checkpoint'])
        result=[]
        for r,s in zip(rows,scripts,strict=True):
            whole,a=editor.analyze(s)
            turn,b=editor.analyze(r['draft'],context=r['context'])
            assert not any(v for q in (a,b)for k,v in q.items()if 'fallback'in k.lower())
            result.append(dict(full=whole,turn=turn))
            if len(result)%80==0:
                print(args.task,len(result),flush=True)
        assert runtime(model)==meta['files']
    file=path(args,args.task)
    file.parent.mkdir(exist_ok=True)
    write(file,dict(records=key,source=fingerprint(scripts),results=result,outputs=fingerprint(result),
                    meta=meta,evaluator=digest(Path(__file__))))
    print('complete',args.task,len(result),flush=True)


def write(file,value):
    if file.exists():
        assert load(file)==value
    else:
        save(file,value)


def report(args):
    rows=cases()
    assert len(rows)==624
    proof={}
    metrics={}
    file=digest(Path(__file__))
    for arm in ('1.8','4B','1.9'):
        record=load(path(args,arm))
        outputs=record.pop('results')
        assert record['records']==fingerprint(rows) and record['evaluator']==file
        assert record['outputs']==fingerprint(outputs)
        proof[arm]=record
        for mode in outputs[0]:
            by={}
            for r,ans in zip(rows,outputs,strict=True):
                s=ans[mode]
                context=r['context']if mode=='full'else ''
                a,b,y=map(letters,(context+r['draft'],context+r['target'],s))
                stats=dict(n=1,exact=int(y==b),unchanged=int(y==a),wrongChange=int(y!=a and y!=b),
                    priorTouched=int(not y.startswith(letters(context))))
                if r['expected']>=0:
                    # A paraphrase can still retain the correct discriminating
                    # modifier. Require it in the request, not just the list.
                    head,mods,tail=TOPICS[r['anchor']]
                    v=mods.split()
                    query=letters(r['draft']).split('的')[0]+'的'
                    item=y.rsplit(query,1)[-1]if query in y else ''
                    found=[i for i,z in enumerate(v)if z in item]
                    stats['selected']=int(found==[r['expected']])
                    stats['otherModifier']=int(bool(found)and found!=[r['expected']])
                    stats['noQuery']=int(not item)
                for group in {r['group'],'repairs'if a!=b else 'controls'}:
                    by.setdefault(group,Counter()).update(stats)
            metrics[arm+'-'+mode]=by
            print(arm,mode,by['repairs'],by['controls'],flush=True)
    assert len({z['source']for z in proof.values()})==1
    write(args.output,dict(evaluator=file,authored=True,development=True,proof=proof,metrics=metrics))


if __name__=='__main__':
    assert __debug__
    p=argparse.ArgumentParser()
    for k in ('work','parent','root','sayit'):
        p.add_argument(k,type=Path)
    p.add_argument('task',choices=['1.8','4B','1.9','score'])
    p.add_argument('--model',type=Path)
    p.add_argument('--version')
    p.add_argument('--output',type=Path)
    args=p.parse_args()
    if args.task=='score':
        report(args)
    else:
        observe(args)

