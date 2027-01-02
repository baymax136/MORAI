"""Evaluation-only AliMeeting headset intervals. No joining or audio edits.

The near-field Train_Ali_near archive has not been used by any 1.9 trainer.
Use its labels to select utterances with real self-repairs, false starts
and a separate evaluation of pauses between turns by the same speaker.
"""
from collections import Counter,defaultdict
from pathlib import Path
import re,sys,hashlib
from field19 import data,load,save,h,digest,fingerprint,letters,manifest,training
from twins19 import grid,PAIRS
from passage19 import LONG
from concurrent19 import SPLIT,GUARD
from ali_fetch19 import HASHES

FORBID=re.compile(r'[<>{}()\[\]&#%$*]|[a-zA-Z0-9]{8,}')
UNIT=r'(分钟|小时|月份|年|月|号|日|点|天|页|万|千|百|个|元|家|间|名|只|斤|张|支|种|次|处|套|位|台|人|岁|条|米|颗|期|辆|楼|级)'
NUMBER=r'[零〇一二三四五六七八九十百千万亿两0-9]{1,7}'
CUE={
    'retract':r'说错|口误|改口|讲错|说反|更正|纠正一下|记错|记反|重新说|我重说|刚才我说|刚才说错|刚才说反|我不是说|我说的是|我指的是|准确地说|说的不对|我收回|弄错了|应该说是',
    'interrupt':r'(?<![对做搞])不对(?!劲|了|的)|哦不(?:[是对])?|呃不是|啊不是|哎不是|不是不是|不不不|等一下我|要不改|改成|换成|改为|改到|还是选|算了还是',
    'count':NUMBER+UNIT+r'.{0,7}(?:不是|不对|哦|啊|改为|应该是|应该|呃|我说|哎|那个|是|有|不是说|不|应该有|应该要)'+NUMBER+r'\1',
    'change':r'(?:[一二三四五六七八九十百千年月日时点号天人]).{0,4}(?:不|改|哦|错|换|还是|应该).{0,3}[二三四五六七八九十百千年月日时点号天]|不是.{1,10}而是|说的是.{1,6}不是|不是说.{1,8}我说|没说.{1,5}我说|我的意思是',
}
CUE={k:re.compile(v) for k,v in CUE.items()}


def protected(work):
    from integrity19 import TRAIN,CALIBRATE,CONFIRM
    seen=set(training(work))
    files=set()
    periods=defaultdict(list)
    enrolled=[*LONG.values(),*sum(map(list,PAIRS.values()),[]),*SPLIT.values(),'restart19']
    for root,names in [(work,set(TRAIN+CALIBRATE+CONFIRM+enrolled)),(work/'extension',['aishelltrain','conference19'])]:
        for name in sorted(names):
            for z in data(root,name):
                files.add(z['sha256'])
                seen.add(h(z['expected']))
                if name in enrolled:
                    pad=GUARD+abs(z.get('shift',0))
                    periods[z['session']].append((z['start']-pad,z['stop']+pad))
    for j in range(4):
        for z in manifest(work/'holdout'/str(j),'session17'):
            seen.add(h(z['expected']))
            files.add(z['sha256'])
    for entry in work.glob('**/registry.json'):
        if not entry.parent.name.startswith('text-'):
            continue
        for rows in load(entry).values():
            seen.update(rows)
    return seen,files,periods


def labels(folder):
    source=load(folder/'manifest.json')
    assert source['source']==HASHES[folder.name[4:]]
    assert source['key']==fingerprint(source['items'])
    paths={x['local']:x for x in source['items'] if x['side']=='near'}
    grouped=defaultdict(dict)
    for path,row in sorted(paths.items()):
        if not path.endswith('.TextGrid'):
            continue
        info=Path(path).with_suffix('.pcm').name
        if info not in paths:
            continue
        assert digest(folder/path)==row['sha256'] and digest(folder/info)==paths[info]['sha256']
        stem=Path(path).stem[5:]
        m=re.fullmatch(r'(R\d+_M\d+)_((?:[A-Za-z]_)?SPK\d+)',stem)
        if not m:
            raise ValueError(stem)
        meeting,person=m.groups()
        table=grid(folder/path)
        if len(table)!=1:
            raise ValueError(path)
        line=sorted((a,b,person,t) for a,b,p,t in next(iter(table.values())))
        if folder.name=='ali-Eval':
            assert (folder/('far_'+meeting+'.TextGrid')).is_file(),meeting
        assert person not in grouped[meeting]
        grouped[meeting][person]=(info,paths[info]['frames'],line)
    return grouped


def windows(folder,session,people):
    for person,(file,size,line) in sorted(people.items()):
        competing=sorted(t for q,z in people.items() if q!=person for t in z[-1])
        cursor=0
        for i,(a,_,_,_) in enumerate(line):
            if a<0 or a>=size:
                continue
            while cursor<len(competing) and competing[cursor][1]<=a:
                cursor+=1
            seq=[]
            x=''
            for j,(l,b,p,text) in enumerate(line[i:i+8],i):
                if (b>size or b-a>18*16000 or FORBID.search(text) or
                        j>i and not 0<=l-line[j-1][1]<=48000):
                    break
                x+=text
                seq.append((l,b,text))
                if len(letters(x))>107:
                    break
                if len(letters(x))<10 or b-a<2.2*16000:
                    continue
                overlap=0
                for q in range(cursor,len(competing)):
                    u,v=competing[q][:2]
                    if u>=b:
                        break
                    overlap+=max(0,min(b,v)-max(a,u))
                if overlap>.20*(b-a):
                    continue
                before=line[i-1][1] if i else 0
                after=line[j+1][0] if j+1<len(line) else size
                lo=a-min(2400,max(0,(a-before)//2))
                hi=b+min(2880,max(0,(after-b)//2))
                assert 0<=lo<hi<=size
                gaps=[round((u-r)/16)for (_,r,_),(u,_,_) in zip(seq,seq[1:])]
                cue=next((k for k,v in CUE.items() if v.search(letters(x))),None)
                f=sorted(gaps,reverse=True)
                pause=(len(seq)>=2 and not overlap and 5.2<=(b-a)/16000 and
                       f[0]>=520 and all(len(letters(s))>=3 for _,_,s in seq))
                if not cue and not pause:
                    continue
                parts=[dict(lo=(u-lo)//16,hi=(v-lo)//16,text=t) for u,v,t in seq]
                yield dict(session=session,speaker=person,code=session+'_'+person+f'@{lo}-{hi}',
                    start=lo,stop=hi,seconds=(hi-lo)/16000,source='AliMeeting headset',
                    part=folder.name,file=file,expected=x,cue=cue,turns=parts,
                    pause=pause,pauseMs=f[0] if f else 0,overlap=round(overlap/(b-a),5))


def available(work,kind):
    folder=work/('ali-'+kind)
    group=labels(folder)
    seen,files,periods=protected(work)
    items=[]
    for key,people in sorted(group.items()):
        if len(people)<2:
            continue
        for x in windows(folder,key,people):
            if (h(x['expected']) not in seen and not any(x['start']<d and x['stop']>c
                    for c,d in periods[key])):
                items.append(x)
    return items,files,periods


def scan(work,kind):
    items,_,_=available(work,kind)
    print(kind,len(items),dict(Counter(x['cue'] or '-' for x in items)),
          sum(x['pause'] for x in items),len({x['session'] for x in items}),flush=True)
    save(work/('pool-'+kind+'.json'),dict(rows=items,key=fingerprint(items)))


if __name__=='__main__':
    assert __debug__
    scan(Path(sys.argv[1]),sys.argv[2])
