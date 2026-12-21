"""Exercise assignment reversals and cases with no unique latest intent."""
import argparse
import sys
from pathlib import Path
from collections import Counter
from itertools import product

from field19 import save, fingerprint, digest


def positives():
    for x,y,z in (('小林','老叶','小陆'),('老付','小吕','老沈'),('胡老师','马老师','汪老师')):
        for a,b in (('发件人','收件人'),('寄件人','收件人'),('发货人','收货人')):
            for left,right in ((a,b),(b,a)):
                for verb in ('是','写','填'):
                    original=f'{left}{verb}{x}，{right}{verb}{y}'
                    extra=f'{left}改成{z}，{right}不变'
                    yield 'role',original+'。更正一下，'+extra+'。',original.replace(x,z)+'。'
    for a,b,c in (('泉州','烟台','榆林'),('珠海','福州','岳阳'),('兰州','鄂州','汕头')):
        for travel in ('开往','前往','到'):
            for (change,fixed,old) in (('目的地','出发地',b),('出发地','目的地',a)):
                original=f'我们从{a}{travel}{b}'
                text=f'{original}，哎，{change}改到{c}，{fixed}不变。'
                yield 'route',text,f'{original.replace(old,c)}，{fixed}不变。'
    for a,b in (('交图纸','开讨论会'),('洗床单','修空调'),('发邮件','取材料')):
        yield 'appointment',f'周三{a}，周五{b}。{a}改到周四，{b}时间没变。',f'周四{a}，周五{b}。'
        yield 'appointment',f'周三{a}，周五{b}。{b}改到周二，{a}没变。',f'周三{a}，周二{b}。'
    for verb in ('交给','联系','找','通知','问'):
        for x,y,z in (('小林','老叶','小陆'),('老付','小吕','老沈')):
            yield 'reason',f'{verb}{x}，不对，{verb}{y}，{y}今天休假了，最后{verb}{z}。',f'{y}今天休假了，最后{verb}{z}。'
    for verb,item in (('打开','页'),('翻到','页'),('翻开','章')):
        yield 'order',f'请{verb}第八{item}，不对，第十{item}，又记错了，{verb}第九{item}。',f'请{verb}第九{item}。'
    for verb in ('约在','定在'):
        yield 'confirmation',f'{verb}东门，不对，南门，我看过了，{verb}西门。',f'{verb}西门。'


def negatives():
    for a,b in (('收件人','发件人'),('寄件人','收件人'),('收货人','发货人')):
        for x,y,z in (('小林','老叶','小陆'),('老付','小吕','老沈')):
            prefix=f'{a}写{x}，{b}写{y}。'
            for suffix in (f'{a}改成{z}，{a}不变',f'{a}改成{z}，时间不变',f'{a}改成{z}，{b}也改',
                           f'{a}改成{z}，{b}再看',f'{a}改成{y}，{b}不变',f'{a}改成{z}，{b}改成{x}',
                           f'{a}改成{z}，{b}不变只是备选',f'如果{a}改成{z}，{b}不变'):
                yield 'ambiguous',prefix+suffix+'。',{}
            yield 'same',f'{a}填{x}，{b}填{x}。{a}改成{z}，{b}不变。',{}
    for verb in ('联系','通知','交给','寄给'):
        for term in ('小许','老蔡','刘老师'):
            for join in ('最后','再','然后','再单独','还要','再去'):
                yield 'sequence',f'先{verb}小蓝，不对，{verb}老贺，{join}{verb}{term}。',{}
    for suffix in ('目的地不变','出发地不变'):
        for replacement in ('下周三','下星期','今天','另行通知','未确定','不填','哪儿','中途再定','取消','原地'):
            edited='目的地' if suffix.startswith('出') else '出发地'
            yield 'type',f'我们从苏州到北京，{edited}改成{replacement}，{suffix}。',{}
    for clause in ('周五交图纸','周五开讨论会'):
        yield 'conflict',f'周三交图纸，{clause}。交图纸改到周五，开讨论会没变。',{}
    for kind,t,_ in positives():
        yield 'literal',t+'这是原话，请完整保留。',{}
        yield 'report','同事刚才说'+t,{}
        yield 'hypothetical','如果'+t[:-1]+'的话呢？',{}
        yield 'linked',t,dict(context='以下是客户说的原话。')
        yield 'review',t,dict(audit=dict(overlap=1))
        yield 'glossary',t,dict(terms=(t[:3],))


def run(root,out,backend,layer):
    sys.path[:0]=[str(root),str(root/'model')]
    import resolvefields19 as scope
    import polish19
    if backend=='cuda':
        import torch
        torch.cuda.set_per_process_memory_fraction(.09)
    editor=None if layer else polish19.Editor(root/'model',threads=1,backend=backend,faithful=True)
    failures=[]
    counts=Counter()
    seen=[]
    exact=deferred=sequences=0
    for kind,txt,target,kw in [*((k,t,y,{})for k,t,y in positives()),*((k,t,t,args)for k,t,args in negatives())]:
        counts[kind]+=1
        seen.append((kind,txt,target,kw))
        if editor is None:
            y,trace=scope.review(None,txt,(txt,{}),**kw)
        else:
            y,trace=polish19.revise(editor,txt,**kw)
        if any(v and 'fallback' in key.lower()for key,v in trace.items()):
            raise RuntimeError('unexpected fallback')
        if txt!=target and y==target:
            exact+=1
        # The primary safety policy prohibits resolving receipt-of-goods
        # records. Count these as missed positives even when the safe
        # outcome is a complete deferral. Never waive a changed record.
        if kind=='role' and '收货人' in txt and y==txt:
            deferred+=1
            continue
        # In a sequence, deleting only the explicitly cancelled first
        # attempt is also faithful. The later TWO actions must be exact.
        if kind=='sequence' and y!=txt:
            first,_,corrected,further=txt.split('，')
            if y=='先'+corrected+'，'+further:
                sequences+=1
                continue
        if y!=target:
            failures.append([kind,txt,target,y,trace])
    report=dict(deferred=deferred,intactSequences=counts['sequence']-sequences,repairedSequences=sequences,
                counts=dict(counts),n=len(seen),exact=exact,positive=sum(1 for _ in positives()),
                failed=len(failures),details=failures,source=fingerprint(seen),script=digest(Path(__file__)),
                engine=digest(root/'model'/'repeatedslot19.py'),layer=layer)
    save(out,report)
    print(report['n'],exact,len(failures),Counter(f[0]for f in failures))
    if failures:raise SystemExit(1)


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('root',type=Path)
    p.add_argument('out',type=Path)
    p.add_argument('--backend',choices=('cpu','cuda'),default='cpu')
    p.add_argument('--layer',action='store_true')
    args=p.parse_args()
    run(args.root,args.out,args.backend,args.layer)
