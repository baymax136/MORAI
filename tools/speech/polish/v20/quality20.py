"""Safety regressions for the new revision layer and replayed application outputs."""
import sys,hashlib,math,json
from pathlib import Path
from collections import Counter
HERE=Path(__file__).resolve().parent
w,root=map(Path,sys.argv[1:3])
sys.path[:0]=[str(root),str(root/'model'),str(HERE),str(HERE.parent/'tuning19')]
from field19 import letters,fingerprint,load,save,digest
from textbench import tests
import safety,turn20,safety20

def prove():
    counts=Counter()
    for key,x,options in safety.negatives():
        y,flags=turn20.review(None,x,(x,{}),**options)
        assert safety20.preview(x,(y,flags))[0]==x,(key,x)
        counts[key]+=1
    # A counter or time must not match the suffix of a larger number.
    for unit in ('套','张','件','卷','根','支','袋','箱','瓶','组','条','名','段','把','分钟'):
        for high in ('十','二十','三十','六十','九十'):
            for low in ('二','三','四','五','六','七','八'):
                x='准备'+high+low+unit+'，不是'+low+unit+'，九'+unit+'。'
                y,meta=turn20.review(None,x,(x,{}))
                assert y==x,(x,y)
                counts['partialNumber']+=1
    for form in ('地名是','名字叫','路叫','叫做','署名为','登记的是','名叫','学名','网名'):
        for a,b in [('青','清'),('星','辛'),('书','舒'),('琴','芹'),('燕','艳'),('欣','心')]:
            x='原来的'+form+a+'河，后来换成了'+b+'河。'
            assert safety20.faithful(x,(x.replace(a,b),{}))[0]==x
            counts['nameVeto']+=1
    for x,wrong in [('下周我们不营业，我说反了，下周我们营业。','下周我们不营业。'),
                    ('先从大堂右侧出去，不对，从左侧出去。','从左侧出去。'),
                    ('会议是四点开，不对，会议是五点开，临时取消了。','会议是五点开，临时取消了。')]:
        assert safety20.preview(x,(wrong,{}))[0]==x,x
        counts['previewVeto']+=1
    return dict(n=sum(counts.values()),byTest=dict(counts),wrong=0)

def replay():
    result=prove()
    for suite in ('new','legacy'):
        rows=tests(suite)
        text=load(w/'text'/('ship-'+suite+'.json'))
        previous=load(w/'text'/('final-'+suite+'.json'))
        original=load(w/'text'/('p19-'+suite+'.json'))
        assert fingerprint(rows)==text['inputs']==previous['inputs']==original['inputs']
        assert fingerprint(text['items'])==text['outputs']
        for o,v,old in zip(rows,text['items'],original['items'],strict=True):
            x=o['input']
            result_before=turn20.review(None,x,(old['revision'],old['rev']))
            assert safety20.preview(x,result_before)[0]==v['revision']
        result[suite]=dict(n=len(rows),tag=text['meta']['code'],output=text['outputs'],
            before=fingerprint([[t['text'],t['revision']] for t in previous['items']]),
            after=fingerprint([[t['text'],t['revision']] for t in text['items']]))
    return result

if __name__=='__main__':
    results=replay() if 'replay'in sys.argv[3:] else prove()
    save(w/'gates.json',results)
    print(results)
