"""Extra, untouched natural far-field turns from the development of 1.9.

Use the published headset annotation times and another microphone to estimate
clock alignment, never as features in recognition. Test on channel zero,
never on a synthetic mixture. A second person speaking at the same time is a
separate task, not part of the ordinary character error rate denominator.
"""
from pathlib import Path
from collections import Counter
from statistics import median
import hashlib,re,sys
import numpy as np
from field19 import data,h,letters,load,save,digest,fingerprint,raw
from microphones19 import extract,LIMIT
from headset19 import labels
from turnreserve19 import NAME as ORAL,exclusions
from concurrent19 import ranges,GUARD
from twins19 import features,match

SINGLE='arrayreserve19'
MIXED='crowdreserve19'
LIMITS={SINGLE:480,MIXED:400}
SKIP=re.compile(r'[<>&#%$*\[\]]|[a-zA-Z0-9]{8,}')


def memory(work,parent):
    known,files,periods=exclusions(work,parent)
    for row in data(work,ORAL):
        known.add(h(row['expected']))
        files.add(row['sha256'])
        periods[row['session']].append((row['start']-GUARD,row['stop']+GUARD))
    return known,files,periods


def synchronize(folder,lanes,groups,array):
    """Estimate a session offset from standalone turns, independent of ASR."""
    shifts=[]
    for person,(file,n,line) in sorted(lanes.items()):
        candidates=[(a,b)for batch in groups if len(batch)==1 for a,b,p,_ in batch
                     if p==person and 2.5*16000<=b-a<=15*16000 and 0<=a<b<=n]
        if not candidates:
            continue
        local=features(np.memmap(folder/file,dtype='<i2',mode='r'))
        for a,b in candidates:
            found=match(local,array,a,b)
            if found:
                shifts.append((a,found['shift']))
    if len(shifts)<7:
        return
    center=round(median(row[1] for row in shifts))
    if max(abs(v-center)for _,v in shifts)>3200:
        return
    return sorted(shifts)


def windows(work,doc,tables):
    for source in doc['rows']:
        session=source['session']
        if session not in tables:
            continue
        path=work/'extra-array'/source['name']
        assert digest(path)==source['hash']
        array=np.memmap(path,dtype='<i2',mode='r')
        lanes=tables[session]
        groups=list(ranges(sorted(t for _,_,line in lanes.values()for t in line)))
        support=synchronize(work/'ali-Headset',lanes,groups,features(array))
        if not support:
            continue
        center=round(median(v for _,v in support))
        drift=max(abs(v-center)for _,v in support)
        for i,group in enumerate(groups):
            if len(group)>7 or not group or any(SKIP.search(t) for _,_,_,t in group):
                continue
            a=group[0][0]
            b=max(v for _,v,_,_ in group)
            if not 2.5*16000<=b-a<=17*16000:
                continue
            expected=''.join(t for _,_,_,t in group)
            if not 14<=len(letters(expected))<=128:
                continue
            concurrent=max([max(0,min(y,v)-max(x,u)) for x,y,p,t in group for u,v,q,s in group
                        if p!=q and min(len(letters(t)),len(letters(s)))>=4]+[0])
            if len(group)>1 and concurrent<7200:
                continue
            if len(group)==1 and len(letters(expected))>90:
                continue
            prev=max(y for x,y,p,t in groups[i-1]) if i else 0
            after=groups[i+1][0][0] if i+1<len(groups) else len(array)-center
            lo=a-min((a-prev)//2,3040)
            hi=b+min((after-b)//2,3680)
            if not (0<=lo<=a<b<=hi and 0<=lo+center<hi+center<=len(array)):
                continue
            if min(abs(a-u) for u,_ in support)>16000*180:
                continue
            turns=[dict(speaker=p,lo=(x-lo)//16,hi=(y-lo)//16,text=t)for x,y,p,t in group]
            yield dict(name=MIXED if len(group)>1 else SINGLE,session=session,source='AliMeeting array',
                part='extra-array',file=source['name'],start=lo,stop=hi,shift=center,syncSpread=drift,
                anchors=len(support),seconds=(hi-lo)/16000.,overlap=concurrent/16000.,expected=expected,
                turns=turns,code=session+f'@{lo}-{hi}')


def eligible(z,mem):
    taken,hashes,periods=mem
    if h(z['expected']) in taken:
        return False
    guard=abs(z['shift'])+z['syncSpread']
    return not any(z['start']-guard<d and z['stop']+guard>c for c,d in periods[z['session']])


def mark(z,mem):
    taken,hashes,periods=mem
    taken.add(h(z['expected']))
    hashes.add(z['sha256'])
    pad=abs(z['shift'])+GUARD+z['syncSpread']
    periods[z['session']].append((z['start']-pad,z['stop']+pad))


def content(work,z):
    with (work/z['part']/z['file']).open('rb')as f:
        f.seek((z['start']+z['shift'])*2)
        length=2*(z['stop']-z['start'])
        blob=f.read(length)
    assert len(blob)==length
    return blob


def select(work,parent):
    archive=extract(work)
    assert archive['limit']==LIMIT
    mem=memory(work,parent)
    voices=labels(work/'ali-Headset')
    all_rows=[z for z in windows(work,archive,voices) if eligible(z,mem)]
    print('eligible',len(all_rows),dict(Counter(z['name']for z in all_rows)),flush=True)
    proof=dict(archive=archive['sha'],sources=archive['keys'],limit=archive['limit'],
               selection=fingerprint(all_rows),script=digest(Path(__file__)),panels={})
    for name in (MIXED,SINGLE):
        root=work/name
        root.mkdir(exist_ok=True)
        total=Counter()
        rows=[]
        items=sorted((z for z in all_rows if z['name']==name),key=lambda x:h('microphone19/'+x['code']))
        for z in items:
            if len(rows)>=LIMITS[name]:
                break
            if total[z['session']]>=35 or not eligible(z,mem):
                continue
            pcm=content(work,z)
            sha=hashlib.sha256(pcm).hexdigest()
            if sha in mem[1]:
                continue
            path=root/(z['code']+'.pcm')
            if path.exists():
                assert digest(path)==sha
            else:
                path.write_bytes(pcm)
            row=dict(z,sha256=sha,audio=name+'/'+path.name)
            rows.append(row)
            total[z['session']]+=1
            mark(row,mem)
        assert rows
        dest=root/'manifest.json'
        if dest.is_file():
            assert load(dest)==rows
        save(dest,rows)
        stats=summary(rows)
        print(name,stats,flush=True)
        proof['panels'][name]=stats
    lock=work/'arrayreserve.json'
    assert not lock.exists() or proof==load(lock)
    save(lock,proof)


def summary(rows):
    return dict(n=len(rows),seconds=round(sum(z['seconds']for z in rows),4),
                sessions=len({z['session'] for z in rows}),
                speakers=len({t['speaker']for z in rows for t in z['turns']}),
                references=fingerprint([z['expected']for z in rows]),
                audio=fingerprint([z['sha256']for z in rows]),manifest=fingerprint(rows))


def verify(work,parent):
    proof=load(work/'arrayreserve.json')
    assert proof['script']==digest(Path(__file__)) and proof['limit']==LIMIT
    pool=extract(work)
    assert proof['archive']==pool['sha'] and proof['sources']==pool['keys']
    mem=memory(work,parent)
    for name in (MIXED,SINGLE):
        rows=data(work,name)
        assert proof['panels'][name]==summary(rows)
        for z in rows:
            assert eligible(z,mem) and z['sha256'] not in mem[1]
            assert z['name']==name and (len(z['turns'])>1)==(name==MIXED)
            assert 0<=z['syncSpread']<=3200 and raw(work,z)==content(work,z)
            mark(z,mem)
    return proof


if __name__=='__main__':
    assert __debug__
    select(*map(Path,sys.argv[1:3]))
