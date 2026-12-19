"""Supplemental slot audit, kept apart from character-match statistics.

Designed after inspecting development outputs. The test tolerates
equivalent units, digit formatting, clause order and an explicitly rejected
former alternative. It is not a human rating of fluency. The companion
checks on non-decisions count information retained, not correctness.
"""
from pathlib import Path
from collections import Counter
import argparse,re
from field19 import load,digest,save,fingerprint
from valuecheck19 import normalize
import scopebench19 as cases


def canon(s):
    x=re.sub(r'星期|礼拜','周',normalize(s))
    return (x.replace('周天','周日').replace('公分','厘米')
            .replace('日期不变','时间不变').replace('地点还在原来的地方','地点不变')
            .replace('场地不变','地点不变').replace('地点照旧','地点不变'))


def inspect(z,p):
    x,y,s=map(canon,(z['x'],z['y'],p))
    # An untouched draft is not a resolved correction. A date can still
    # appear explicitly as a *prior* booking without changing the final one.
    active=not re.search(r'也许|可能|不一定|待定|未定|暂定|不确定|没说|仍在商量|[？?]',p)
    if z['group']=='calendar':
        target=re.fullmatch(r'(.+?)改到(周[1-6日])(.*)',y)
        topic,final,tail=target.groups()
        days=re.findall(r'周[1-6日]',s)
        primary=bool(days and days[-1]==final and topic in s)
        block=bool(len(days)>1 and not (len(days)==2 and
               re.search(r'(?:原来[说是]?|原定在?|原本说|本来是|最初)(?:周[1-6日]).*改[成到为在]'+final,s)))
        full=primary and not block and tail in s
        retired=any(k in s for k in re.findall(r'周[1-6日]',x)[:-1] if k!=final)
    elif z['group']=='outing':
        why,goal,after=z['y'][:-1].split('，')
        leader,act=goal.split('还是去')
        prev=canon(z['x'].split('去')[1].split('吧')[0])
        main=canon(act).removeprefix('参加')
        primary=main in s and '不去'+main not in s
        retired=prev in s and not any(word+prev in s for word in ('不去','放弃','不再去','取消'))
        date=re.findall('明天|后天|周末|周[1-6日]',canon(leader))
        assert len(date)==1
        agent=canon(leader).removesuffix(date[0]).replace('咱们','我们').replace('咱俩','我俩')
        full=(primary and not retired and canon(why)in s and canon(after)in s and
              agent in s.replace('咱们','我们').replace('咱俩','我俩') and date[0]in s)
    elif z['group']=='parallel':
        why,new,other=map(canon,z['y'][:-1].split('，'))
        orig=canon(z['x'].split('，')[0])
        required=other.replace('还是','')
        normal=s.replace('还是','')
        retired=orig in s
        primary=new in s and required in normal
        full=primary and not retired and why in s
    else:
        assert z['group']=='dimensions'
        title,axis,value,second,held=re.fullmatch(r'(.+?)([长宽高])(5[厘毫]?米)([长宽高])(3[厘毫]?米)',y).groups()
        normal=s.replace('为','').replace('是','')
        retired=axis+'2'+value[1:]in normal
        primary=axis+value in normal and second+held in normal
        full=primary and title in normal and not retired
    return bool(primary),bool(retired),bool(full and s!=x and active)


def measure(path):
    doc=load(path)
    inputs=cases.cases()
    assert doc['source']==fingerprint(inputs) and doc['evaluator']==digest(Path(cases.__file__))
    assert doc['outputs']==fingerprint(doc['values'])
    assert doc['scores']==cases.metrics(inputs,doc['values'])
    counts={}
    flags=[]
    for idx,(item,y)in enumerate(zip(inputs,doc['values'],strict=True)):
        x=item['x']
        if item['group']=='control':
            counter=counts.setdefault('control',Counter())
            def values(line):
                return Counter(re.findall(r'周[1-6日]|[1-9][毫厘]?米|明天|后天|周末|下周|今晚|今天',canon(line)))
            old,new=values(x),values(y)
            assert old
            counter.update(n=1,normalized=int(canon(x)==canon(y)),allMentions=int(old==new),
                           allDistinct=int(set(old)==set(new)),lostValue=int(bool(set(old)-set(new))))
            continue
        assert inspect(item,item['y'])==(True,False,True)
        assert not inspect(item,x)[2]
        main,old,full=inspect(item,y)
        flags.append([idx,main,old,full])
        for k in (item['group'],'correction'):
            counts.setdefault(k,Counter()).update(n=1,primary=int(main),former=int(old),complete=int(full),
                  unchanged=int(canon(x)==canon(y)),strict=int(x!=y and y==item['y']))
    print(path.name,dict(counts['correction']),dict(counts['control']),flush=True)
    return dict(data=doc['source'],model=doc['meta'],source=digest(path),counts=counts,flags=flags)


if __name__=='__main__':
    assert __debug__
    p=argparse.ArgumentParser()
    p.add_argument('output',type=Path)
    p.add_argument('files',type=Path,nargs=3)
    a=p.parse_args()
    out={tag:measure(file)for tag,file in zip(['1.8','4B','1.9'],a.files,strict=True)}
    assert all(v['model'].get('version',k)==k for k,v in out.items()if k!='4B')
    report=dict(method=digest(Path(__file__)),runs=out)
    if a.output.exists():
        assert report==load(a.output)
    else:
        save(a.output,report)
