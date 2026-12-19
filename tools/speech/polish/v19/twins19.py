"""Simultaneous AliMeeting headset / distant microphone evaluation.

There is no access by either recognizer to the companion channel or the
labels. Paired sampling is chronological within a session, deterministic
across sessions, selected without running a decoder. No cuts are simulated.
"""
from pathlib import Path
from collections import Counter,defaultdict
import argparse,hashlib,re
import numpy as np
from scipy.signal import correlate
from field19 import data,load,save,digest,h,letters,fingerprint
from practice19 import DENY
from ali_fetch19 import HASHES

PAIRS={'Eval':('headdev','arraydev'),'Test':('head19','array19')}
STRIDE=320
# Each mic gets a crop of identical length. Search over simultaneous speech
# and far-field lag, with separate checks on the two halves of the turn.
RADIUS=8*16000//STRIDE


def grid(file):
    tables={}
    for part in re.split(r'item \[\d+\]:',file.read_text('utf8').replace('\r',''))[1:]:
        speaker=re.search(r'name\s*=\s*"([^"]+)"',part)[1]
        assert speaker not in tables
        terms=re.findall(r'xmin\s*=\s*([\d.]+)\s+xmax\s*=\s*([\d.]+)\s+text\s*=\s*"([^"]*)"',part)
        if len(terms)!=int(re.search(r'intervals:\s*size\s*=\s*(\d+)',part)[1]):
            raise ValueError('Inconsistent interval labels: '+file.name)
        tables[speaker]=[(round(float(a)*16000),round(float(b)*16000),speaker,s.strip())
                         for a,b,s in terms if s.strip() and float(a)<float(b)]
    assert tables
    return tables


def features(pcm):
    n=len(pcm)//STRIDE
    out=[]
    frame=np.hanning(STRIDE).astype('f')
    edges=[2,10,24,50,89,149]
    for i in range(0,n,4096):
        raw=pcm[i*STRIDE:min(n,i+4096)*STRIDE].reshape(-1,STRIDE)
        p=np.abs(np.fft.rfft(raw*frame))**2
        part=np.stack([p[:,a:b].mean(1) for a,b in zip(edges,edges[1:])],1)
        out.append(np.log(np.sqrt(part)+140.))
    return np.concatenate(out).astype('f8')


def similarity(near,far):
    # Normalized sliding cross-correlation per frequency band.
    a=near-near.mean(0)
    den=(a*a).sum(0)
    def window(x):
        y=np.vstack((np.zeros((1,5)),np.cumsum(x,axis=0)))
        return y[len(a):]-y[:-len(a)]
    var=window(far*far)-window(far)**2/len(a)
    scores=np.stack([correlate(far[:,i],a[:,i],mode='valid') for i in range(5)],axis=1)
    return (scores/np.sqrt(np.maximum(1.e-8,den*var))).mean(1)


def match(near,far,a,b):
    start,end=a//STRIDE,b//STRIDE
    lo,hi=max(0,start-RADIUS),min(len(far),end+RADIUS)
    n=end-start
    if not 100<=n<=900 or hi-lo<n or end>len(near):
        return
    target=near[start:end]
    scores=similarity(target,far[lo:hi])
    peak=int(scores.argmax())
    corr=scores[peak]
    rivals=scores[np.abs(np.arange(len(scores))-peak)>9]
    if corr<.47 or rivals.size==0 or corr-rivals.max()<.12:
        return
    center=lo+peak
    scores2=[]
    for u,v in [(0,n//2),(n//2,n)]:
        l=max(0,center+u-12)
        z=similarity(target[u:v],far[l:min(len(far),center+v+12)])
        if z[center+u-l]<.31 or abs(int(z.argmax())+l-center-u)>3:
            return
        scores2.append(round(float(z[center+u-l]),4))
    return dict(shift=(center-start)*STRIDE,match=round(float(corr),4),halves=scores2)


def session(folder,label,tally):
    spec=grid(label)
    key=label.stem[len('far_'):]
    farpaths=list(folder.glob('far_'+key+'_*.pcm'))
    if len(farpaths)!=1:
        tally['sessionsMissing']+=1
        return
    far=np.memmap(farpaths[0],dtype='<i2',mode='r')
    spectral=features(far)
    turns=sorted(z for values in spec.values() for z in values)
    lanes=defaultdict(list)
    edge=0
    for i,(start,end,speaker,text) in enumerate(turns):
        tally['intervals']+=1
        prev=edge
        edge=max(edge,end)
        after=turns[i+1][0] if i+1<len(turns) else end
        # Unambiguous single-speaker intervals only. Padding never enters
        # another turn or the next selected window.
        if prev>start or end>after:
            tally['overlap']+=1
            continue
        if (not 2.25<=float(end-start)/16000<=16.8 or not 10<=len(letters(text))<=90 or
                re.search(r'[<>&#%$*\[\]]',text)):
            tally['lengthOrTag']+=1
            continue
        a=start-min((start-prev)//2,2560)
        b=end+min((after-end)//2,3040)
        lanes[speaker].append((start,end,text,a,b))
    for speaker,rows in sorted(lanes.items()):
        if not re.fullmatch(r'[a-zA-Z0-9_]+',speaker):
            tally['speaker']+=len(rows)
            continue
        index=folder/('near_'+key+'_'+speaker+'.TextGrid')
        if not index.exists():
            tally['speaker']+=len(rows)
            continue
        names={(a,b,s) for lane in grid(index).values() for a,b,_,s in lane}
        source=index.with_suffix('.pcm')
        mic=np.memmap(source,dtype='<i2',mode='r')
        local=features(mic)
        for start,end,text,a,b in rows:
            if (start,end,text) not in names:
                tally['labelDisagreement']+=1
                continue
            alignment=match(local,spectral,start,end)
            if not alignment:
                tally['sync']+=1
                continue
            shift=alignment['shift']
            if not (0<=a<b<=len(mic) and 0<=a+shift<b+shift<=len(far)):
                tally['bounds']+=1
                continue
            yield dict(expected=text,speaker=speaker,session=key,start=a,stop=b,**alignment,
                       source='AliMeeting',near=source.name,far=farpaths[0].name,
                       code=key+'-'+speaker+f'@{a}-{b}',seconds=(b-a)/16000.)


def tensors(folder,rec,far):
    name=rec['far' if far else 'near']
    offset=rec['shift'] if far else 0
    with (folder/name).open('rb') as f:
        f.seek(2*(rec['start']+offset))
        n=2*(rec['stop']-rec['start'])
        data=f.read(n)
        assert len(data)==n
        return data


def build(work,split,count_only=False):
    folder=work/('ali-'+split)
    source=load(folder/'manifest.json')
    assert source['source']==HASHES[split] and fingerprint(source['items'])==source['key']
    for record in source['items']:
        assert digest(folder/record['local'])==record['sha256']
    deny=set()
    prior=set()
    earlier=DENY+(list(PAIRS['Eval']) if split=='Test' else [])
    for k in earlier:
        for row in data(work,k):
            deny.add(h(letters(row['expected'])))
            prior.add(row['sha256'])
    tally=Counter()
    choices=[]
    for path in sorted(folder.glob('far_*.TextGrid')):
        items=list(session(folder,path,tally))
        print(split,path.stem,len(items),flush=True)
        choices+=items
    # Prevent offset rounding from giving two far-field clips any shared PCM.
    limits=defaultdict(int)
    rows=[]
    for z in sorted(choices,key=lambda t:(t['session'],t['start'])):
        key=h(letters(z['expected']))
        if key in deny:
            tally['duplicate']+=1
            continue
        if limits[z['session']]>z['start']+z['shift']:
            tally['touching']+=1
            continue
        deny.add(key)
        limits[z['session']]=z['stop']+z['shift']
        rows.append(z)
    rejected=sum(v for k,v in tally.items() if k not in ('intervals','sessionsMissing'))
    assert len(rows)+rejected==tally['intervals']
    print(split,'available',len(rows),tally,flush=True)
    if count_only:
        return
    rows.sort(key=lambda t:h('MORAI19:simul:'+t['code']))
    quota=500 if split=='Eval' else 1800
    chosen=rows[:quota]
    assert len(chosen)>=min(160,quota)
    tally['unsampled']=len(rows)-len(chosen)
    panels={}
    for i,name in enumerate(PAIRS[split]):
        dest=work/name
        dest.mkdir(exist_ok=True)
        items=[]
        for j,record in enumerate(chosen):
            pcm=tensors(folder,record,i==1)
            sha=hashlib.sha256(pcm).hexdigest()
            if sha in prior:
                raise ValueError('Duplicate PCM')
            prior.add(sha)
            file=name+'/'+str(j)+'.pcm'
            (work/file).write_bytes(pcm)
            items.append(dict(record,audio=file,sha256=sha))
        save(dest/'manifest.json',items)
        panels[name]=dict(sha=fingerprint([z['sha256'] for z in items]),rows=fingerprint(items))
    lock=dict(source=source['source'],split=split,channel=0,n=len(chosen),excluded=dict(tally),
        sessions=len({z['session'] for z in chosen}),seconds=sum(z['seconds'] for z in chosen),
        syncMedian=float(np.median([z['match'] for z in chosen])),
        maxDriftMs=max(abs(z['shift']) for z in chosen)//16,
        references=fingerprint([z['expected'] for z in chosen]),panels=panels)
    print('selected',split,len(chosen),fingerprint(lock),flush=True)
    save(work/('twins-'+split+'.json'),lock)


if __name__=='__main__':
    assert __debug__
    p=argparse.ArgumentParser()
    p.add_argument('work',type=Path)
    p.add_argument('split',choices=PAIRS)
    p.add_argument('--count',action='store_true')
    args=p.parse_args()
    build(args.work,args.split,args.count)
