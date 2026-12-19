"""Reproducible context replay derived from an existing authored panel.

A shared full-text input including intervening conversation is replayed
without any instruction change. A second probe passes previous utterances
as read-only context to MORAI models. The stock 4B interface is single-input.
The two tasks are scored separately. Near, distant and source items overlap.
"""
import argparse,re,sys
from pathlib import Path
from collections import Counter
from field19 import fingerprint,digest,load,save,letters
from written19 import tests

OLD=('blind19','blind18','confirm18','echo','dialogue','transfer','layers19','converse19',
     'breaks19','confirm19','renew19')
THIRD=('finaltext19',)
DEV='外面的雨还没停，雨伞就放在门边，你回去的时候记得带上。上午来送纸箱的师傅打过电话，中午一点之前到，你到时记得出去看一眼。听说隔壁办公室新买了台打印机。楼下便利店还在装修，这几天都没开门。我去打两杯水，稍微等一下，这儿还有一件事情没说完。'
BACKGROUND=(
    '刚才出门才发现门把手松了，工具包在柜子里面，晚点再拧一下就好。院子里的桂花开了好几天了，风一吹花瓣落得满地都是。我早晨扫过门口，吃完晚饭应该还要再扫一遍。路边那棵石榴树今年倒是结了不少果子。说回刚才的事。',
    '今天大家来得真早。路上有点堵，不过我出门的时候赶上了第一班车，反而很顺利。到的时候门还锁着，我在外面等了几分钟就有人来开门了。矿泉水还在纸箱里，有需要的可以自己拿。对了，我刚好想起来还有句话得说。',
    '昨天晚上家里包了点馄饨，早上起来煮了一小碗，刚好吃完。现在冰箱里还剩一点肉馅，打算晚上蒸个鸡蛋羹。楼下新开一家水果店，橙子挺甜的，就是去晚了总卖光。上午开会我可能晚到几分钟，大家先聊着。嗯，还有件事。',
    '咱们先坐这边吧，窗边太阳晒得厉害，我去把窗帘拉一下。楼下的人刚送了点热茶过来，想喝咖啡的话茶水间还有半壶。我把椅子再往里挪一点儿，让大家走动方便些。麻烦稍微等一下，我找个地方把手上的东西放好。好了，咱们接着说。')


def split(row):
    x,y=row['input'],row['expected']
    group=row['group']
    if not (group in ('intact','unchanged','contrast','preserve','semantic') or group.startswith('gap')):return
    if not 8<=len(x)<=135 or '\n'in x:return
    edge=next((i for i,(a,b)in enumerate(zip(x,y))if a!=b),len(x))
    cuts=[m.end()for m in re.finditer(r'[；。，？！!?]',x)if 5<=m.end()<=len(x)-4 and m.end()<edge]
    if not cuts:return
    k=min(cuts,key=lambda n:abs(n-len(x)*.5))
    assert x[:k]==y[:k]
    kind='gap'if group.startswith('gap')else ('semantic'if x!=y else 'safe')
    if kind=='safe'and not re.search('[一-鿿]{2}',x[k:]):return
    if x[k:]!=y[k:]and not(kind=='semantic'or 2<=len(y)-len(x)<=8):return
    return kind,x[:k],x[k:],y[k:]


def cases(parent,suite):
    seen=set()
    result=[]
    for name in THIRD if suite=='third'else OLD:
        for idx,item in enumerate(tests(parent,name)):
            p=split(item)
            if not p or p in seen:continue
            seen.add(p)
            group,context,text,target=p
            pad=BACKGROUND[int(fingerprint([name,item['input']])[:8],16)%len(BACKGROUND)]if suite=='third'else DEV
            for depth,prior in [('near',context),('far',context+pad)]:
                assert len(prior)<=384 and len(prior)+len(text)<=480
                result.append(dict(source=name,row=idx,group=group,depth=depth,prior=prior,draft=text,target=target))
    return result


def inputs(rows):
    return [r['prior']+r['draft']for r in rows]


def attribution(rows):
    return dict(source=fingerprint(rows),inputs=fingerprint(inputs(rows)),n=len(rows),
                script=digest(Path(__file__)),format=1)


def file(args,kind):
    path=args.version if kind=='1.9'else 'base'
    return args.work/'history-probe'/args.suite/path/(kind+'.json')


def previous(args,rows):
    # The short inputs are byte-identical to the paired authored benchmark.
    # Reuse them only with the same row and output integrity checks.
    from bounded19 import exclusive,run_batch
    info=load(args.parent/'corpus18.json')['sayit']
    outputs=[None]*len(rows)
    original={}
    for i,r in enumerate(rows):
        if r['depth']!='near':continue
        k=r['source']
        if k not in original:
            items=tests(args.parent,k)
            f=load(args.work/'written'/'previous'/(k+'-4B.json'))
            assert f['data']==fingerprint(items)and f['info']==info
            assert f['outputs']==fingerprint(f['results'])and len(items)==len(f['results'])
            original[k]=list(zip(items,f['results'],strict=True))
        src,res=original[k][r['row']]
        assert src['input']==r['prior']+r['draft']
        outputs[i]=dict(full=res['text'])
    todo=[(str(i),r['prior']+r['draft'])for i,r in enumerate(rows)if r['depth']=='far']
    with exclusive(args.work):
        for start in range(0,len(todo),128):
            group=dict(todo[start:start+128])
            found=run_batch(args,info,group)
            for key in group:
                outputs[int(key)]=dict(full=found[key]['text'],capped=bool(found[key].get('capped')))
            print('4B',start+len(group),flush=True)
    return dict(stock=info,protocol=digest(Path(__file__).with_name('bounded19.py'))),outputs


def current(args,rows):
    from bench19 import start,runtime
    root=args.model if args.task=='1.9'else args.parent
    if args.task=='1.8':
        from baseline19 import load18
        editor=load18(root)[0]
    else:editor=start(root)[0]
    key=dict(files=runtime(root),checkpoint=editor.config['checkpoint'],version=editor.edition)
    results=[]
    for i,r in enumerate(rows):
        prior,turn=r['prior'],r['draft']
        full,a=editor.analyze(prior+turn)
        tail,b=editor.analyze(turn,context=prior)
        assert not any(v for state in (a,b)for k,v in state.items()if 'fallback'in k.lower())
        results.append(dict(full=full,turn=tail))
        if len(results)%100==0:print(args.task,len(results),flush=True)
    assert key['files']==runtime(root)
    return key,results


def score(rows,results):
    sections={}
    for item,v in zip(rows,results,strict=True):
        for mode in ('turn','full'):
            if mode not in v:continue
            prior=item['prior']if mode=='full'else ''
            x=prior+item['draft']
            target=prior+item['target']
            value=v[mode]
            exact=letters(value)==letters(target)
            same=letters(value)==letters(x)
            label=item['depth']+'-'+mode
            group=sections.setdefault(label,{})
            group.setdefault(item['group'],Counter()).update(
                n=1,exact=int(exact),strict=int(value==target),unchanged=int(same),literal=int(value==x),
                priorMismatch=int(not letters(value).startswith(letters(prior))),wrong=int(not exact and not same),
                capped=int(bool(v.get('capped'))))
    return sections


def run(args):
    folder=args.work/'history-probe'/args.suite
    rows=cases(args.parent,args.suite)
    meta=attribution(rows)
    lock=folder/'lock.json'
    if args.task=='lock':
        if not lock.is_file():save(lock,meta)
        assert load(lock)==meta
        print('locked',meta['n'],meta['inputs'])
        return
    assert load(lock)==meta
    if args.task=='score':
        scorecard={}
        proof={}
        for model in ('1.8','1.9','4B'):
            path=file(args,model)
            doc=load(path)
            assert doc['key']==meta and doc['outputs']==fingerprint(doc['results'])
            assert len(doc['results'])==len(rows)
            proof[model]=dict(model=doc['model'],file=digest(path),outputs=doc['outputs'])
            scorecard[model]=score(rows,doc['results'])
            print(model,{k:[(v0,counts['exact'],counts['n'],counts['wrong'])for v0,counts in v.items()]
                        for k,v in scorecard[model].items()})
        save(args.output,dict(key=meta,proof=proof,groups=scorecard))
        return
    dest=file(args,args.task)
    if dest.exists():raise FileExistsError(dest)
    key,results=previous(args,rows)if args.task=='4B'else current(args,rows)
    assert len(results)==len(rows) and all(type(v.get('full'))is str for v in results)
    save(dest,dict(key=meta,model=key,results=results,outputs=fingerprint(results)))
    print('done',args.task,len(results))


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Checks required')
    p=argparse.ArgumentParser()
    for n in ('work','parent','root','sayit'):p.add_argument(n,type=Path)
    p.add_argument('suite',choices=('dev','third'))
    p.add_argument('task',choices=('lock','1.8','1.9','4B','score'))
    p.add_argument('--model',type=Path)
    p.add_argument('--version')
    p.add_argument('--output',type=Path)
    run(p.parse_args())

