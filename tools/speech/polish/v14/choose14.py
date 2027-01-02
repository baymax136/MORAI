"""Choose the generator on historical regressions and the development split only."""
import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
from contrast import key
from fourteenth import Editor, digest
from thirteenth import Editor as Previous
from judge import letters
from stress import cases, LOCK
from validation import distance


def evaluate(model,previous,work):
    editor=Editor(model,threads=3)
    report=dict(checkpoint=editor.config['checkpoint'],suites={},routing=Counter(),
                source={x.name:digest(x) for x in Path(__file__).parent.glob('*.py') if x.name in ('senses14.py','select14.py','fourteenth.py')})
    old=Previous(previous/'model',threads=3)
    for name in ('text','voice'):
        history=json.loads((previous/(name+'.json')).read_text('utf8'))
        if old.config['checkpoint']!=history['model']:
            raise ValueError('Wrong baseline')
        for r in history['rows']:
            s=report['suites'].setdefault(r['suite'],Counter())
            v,counts=editor.analyze(r['input'])
            report['routing'].update(counts)
            hit=key(v)==key(r['expected'])
            baseline=key(old.polish(r['input']))==key(r['expected'])
            s.update(n=1,baseline=int(baseline),exact=int(hit),new=int(hit and not baseline),
                     regression=int(not hit and baseline),damage=int(r['exact']['asr'] and not hit),
                     edits=distance(key(v),key(r['expected'])))
    # The 1.3 ASCEND panel is a development set for 1.4. Re-run the same
    # input with both engines. It is disjoint by clip ID from the final benchmark.
    folder=work/'session13'
    pairs=json.loads((folder/'manifest.json').read_text('utf8'))
    asr=json.loads((folder/'asr.json').read_text('utf8'))
    for p,rec in zip(pairs,asr,strict=True):
        assert rec['code']==p['code'] and rec['sha256']==p['sha256']
        for name,x in [('dialogue',p['original']),('recognized',rec['segments'][0]['text'])]:
            s=report['suites'].setdefault(name,Counter())
            y=letters(p['expected'])
            kwargs={}
            if name=='recognized':
                kwargs=dict(segments=rec['segments'],pcm=(folder/(p['code']+'.pcm')).read_bytes())
            v,counts=editor.analyze(x,**kwargs)
            report['routing'].update(counts)
            hit=letters(v)==y
            baseline=letters(old.polish(x,**kwargs))==y
            s.update(n=1,baseline=int(baseline),exact=int(hit),new=int(hit and not baseline),
                     regression=int(not hit and baseline),damage=int(letters(x)==y and not hit),
                     edits=distance(letters(v),y))
    # Separate sanity panel for the new bounded repair action. No final test rows.
    checks=[
        ('蓝牙链接不太稳定。','链接','连接'),('建议检查服务器的负载日记。','日记','日志'),
        ('先清理浏览器的缓冲。','缓冲','缓存'),('要不要把连接复制给你？','连接','链接'),
        ('物理课要记很多计算公司。','公司','公式'),('请看这个网络请求的超市设置。','超市','超时'),
        ('超过了允许的最大重试次。','重试次','重试次数'),('安卓手机上的语音输好用吗？','语音输','语音输入'),
        ('我准备在图书管借书。','图书管','图书馆'),('我们刚上架了新的语音拾别系统。','拾别','识别'),
        ('任务管理器里有个进城。','进城','进程'),('注意观察溶液发生的化学反映。','反映','反应'),
        ('他拿着收银小票在超市门口等我。','',''),('这家公司在招聘司机。','',''),
        ('群里发的链接好像失效了。','',''),('这门课的主题是语言表达能力。','',''),
        ('这次是我忘了给电脑充电。','',''),('他很难很难忘记那些往事。','',''),
        ('他来了。他来了就让他先进屋。','',''),('我答应。我答应的理由其实很简单。','',''),
        ('开车进城以后别忘记加油。','',''),('为了避免误会我把这件事写进了日记。','',''),
        ('化学反应发生得很快。','',''),('这份材料已经反映了学生的意见。','','')]
    for x,bad,good in checks:
        s=report['suites'].setdefault('sense',Counter())
        y=key(x.replace(bad,good))
        out=editor.polish(x)
        hit=key(out)==y
        before=key(old.polish(x))==y
        s.update(n=1,baseline=int(before),exact=int(hit),new=int(hit and not before),
                 regression=int(not hit and before),damage=int(not bad and not hit),edits=distance(key(out),y))
    # Fixed 1.3 cross-segment cases, evaluated as text only here.
    dev=report['dev']=Counter()
    for name in ('pairs',):
        for r in json.loads((previous/(name+'.json')).read_text('utf8'))['rows']:
            x,y=r['input'],key(r['expected'])
            v,counts=editor.analyze(x)
            report['routing'].update(counts)
            dev.update(n=1,raw=distance(key(x),y),edits=distance(key(v),y),exact=int(key(v)==y),
                       damage=int(key(x)==y and key(v)!=y))
    sense=report['contrast']=Counter()
    for item in json.loads((previous/'ambiguity.json').read_text('utf8'))['rows']:
        result=editor.polish(item['input'])
        field='correct' if item['group']=='应替换' else 'keep'
        sense[field]+=int(key(result)==key(item['expected']))
    if report['routing']['fallback'] or report['routing']['proposalFallback']:
        raise ValueError('Failed generation')
    return report


def stress(model):
    editor=Editor(model,threads=3)
    sample=list(cases(215007))
    stats=dict(distinct=len({x for _,x,_ in sample}),n=len(sample),
               casesSHA256=hashlib.sha256(json.dumps(sample,ensure_ascii=False).encode()).hexdigest(),suites={})
    cache={}
    for tag,x,y in sample:
        if x not in cache:
            value,trace=editor.analyze(x)
            if trace.get('fallback'):
                raise RuntimeError('Generator failed')
            cache[x]=value
        v=cache[x]
        stats['suites'].setdefault(tag,Counter()).update(n=1,preserved=int(LOCK.findall(x)==LOCK.findall(v)),
              exact=int(v==y if tag=='literal' else key(v)==key(y)))
    return stats


if __name__=='__main__':
    p=argparse.ArgumentParser()
    for name in ('model','previous','work','output'):
        p.add_argument(name,type=Path)
    p.add_argument('--stress',action='store_true')
    a=p.parse_args()
    stats=stress(a.model) if a.stress else evaluate(a.model,a.previous,a.work)
    print(stats)
    a.output.write_text(json.dumps(stats,indent=2),'utf8')
