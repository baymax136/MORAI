"""Single far-mic mixed speech. Select whole, nonoverlapping clusters by clock.

The annotations contain the different people's own time ranges. Neither
the individual channels nor the reference intervals reach the recognizer.
"""
from collections import Counter,defaultdict
from pathlib import Path
import hashlib,re,sys
from statistics import median
from twins19 import grid,HASHES,PAIRS
from passage19 import LONG
from field19 import data,load,save,digest,fingerprint,h,letters

SPLIT={'Eval':'interdev','Test':'inter19'}
QUOTA={'Eval':360,'Test':780}
GUARD=4800


def ranges(turns):
    group=[]
    last=-1
    for t in turns:
        if t[0]>=last and group:
            yield group
            group=[]
        last=max(last,t[1])
        group.append(t)
    if group:
        yield group


def candidates(folder,path,shifts):
    key=path.stem[len('far_'):]
    if len(shifts[key])<2:
        return
    paths=list(folder.glob('far_'+key+'_*.pcm'))
    if len(paths)!=1:
        return
    source=paths[0]
    samples=source.stat().st_size//2
    offset=round(median(shifts[key]))
    # Same-session empirical bound for time comparisons, never an ASR feature.
    error=max(abs(offset-z) for z in shifts[key])
    groups=list(ranges(sorted(t for row in grid(path).values() for t in row)))
    for j,items in enumerate(groups):
        if not 2<=len(items)<=7 or len({t[2] for t in items})<2:
            continue
        a=items[0][0]
        b=max(y for x,y,p,t in items)
        if not 2.5*16000<=b-a<=17*16000:
            continue
        if any(re.search(r'[<>&#%$*\[\]]|[a-zA-Z0-9]{8,}',t) for x,y,p,t in items):
            continue
        labels=[letters(t) for x,y,p,t in items]
        if sum(map(len,labels))>138 or sum(map(len,labels))<14:
            continue
        # At least two substantive concurrent turns, not a short backchannel.
        concurrent=max([max(0,min(y,v)-max(x,u)) for x,y,p,t in items for u,v,q,s in items
                        if p!=q and min(len(letters(t)),len(letters(s)))>=4]+[0])
        if concurrent<7200:
            continue
        before=max(v for u,v,_,_ in groups[j-1]) if j else 0
        after=groups[j+1][0][0] if j+1<len(groups) else samples-offset
        lo=a-min((a-before)//2,3040)
        hi=b+min((after-b)//2,3680)
        assert before<=lo<hi<=after
        if not 0<=lo+offset<hi+offset<=samples:
            continue
        parts=[dict(speaker=p,lo=(x-lo)//16,hi=(y-lo)//16,text=t)for x,y,p,t in items]
        yield dict(session=key,source='AliMeeting far',file=source.name,part=folder.name,
                   start=lo,stop=hi,shift=offset,syncSpread=error,overlap=concurrent/16000.,
                   seconds=(hi-lo)/16000.,expected=''.join(t for x,y,p,t in items),
                   turns=parts,code=key+f'@{lo}-{hi}')


def build(work):
    from integrity19 import TRAIN,CALIBRATE,CONFIRM
    known=set()
    used=set()
    locked=defaultdict(list)
    for root,names in ((work,TRAIN+CALIBRATE+CONFIRM+['restart19']),
                       (work/'extension',['aishelltrain','conference19'])):
        for name in names:
            for row in data(root,name):
                known.add(h(row['expected']))
                used.add(row['sha256'])
                if name in [*LONG.values(),*sum(map(list,PAIRS.values()),[]),'restart19']:
                    pad=GUARD+abs(row.get('shift',0))
                    locked[row['session']].append((row['start']-pad,row['stop']+pad))
    for split,name in SPLIT.items():
        folder=work/('ali-'+split)
        source=load(folder/'manifest.json')
        assert source['source']==HASHES[split] and fingerprint(source['items'])==source['key']
        for row in source['items']:
            assert digest(folder/row['local'])==row['sha256']
        shifts=defaultdict(list)
        for r in data(work,PAIRS[split][0]):
            shifts[r['session']].append(r['shift'])
        available=[z for p in sorted(folder.glob('far_*.TextGrid')) for z in candidates(folder,p,shifts)]
        samples=[]
        active=Counter()
        dest=work/name
        dest.mkdir(exist_ok=True)
        for item in sorted(available,key=lambda q:h('simultaneous19/'+q['code'])):
            if len(samples)>=QUOTA[split]:
                break
            skey=item['session']
            a,b=item['start']+item['shift'],item['stop']+item['shift']
            if h(item['expected']) in known or any(a<d and b>c for c,d in locked[skey]):
                continue
            with (folder/item['file']).open('rb') as f:
                f.seek(a*2)
                pcm=f.read(2*(b-a))
            assert len(pcm)==2*(b-a)
            sha=hashlib.sha256(pcm).hexdigest()
            if sha in used:
                continue
            relative=name+'/'+item['code']+'.pcm'
            path=work/relative
            if path.exists():
                assert digest(path)==sha
            else:
                path.write_bytes(pcm)
            active[skey]+=1
            samples.append(dict(item,sha256=sha,audio=relative))
            locked[skey].append((a,b))
            known.add(h(item['expected']))
            used.add(sha)
        manifest=dest/'manifest.json'
        assert len(samples)>=100
        assert not manifest.exists() or load(manifest)==samples
        save(manifest,samples)
        print(name,'available',len(available),'n',len(samples),'sessions',len(active),
              'seconds',round(sum(z['seconds'] for z in samples),1),'hash',fingerprint(samples),flush=True)


if __name__=='__main__':
    assert __debug__
    build(Path(sys.argv[1]))
