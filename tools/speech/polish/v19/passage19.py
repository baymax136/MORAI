"""Long-form foreground dictation from untouched AliMeeting headset time ranges."""
import argparse,hashlib,re
from collections import defaultdict,Counter
from pathlib import Path
from field19 import load,save,digest,h,letters,fingerprint,data
from twins19 import grid,PAIRS,HASHES
from practice19 import DENY

LONG={'Eval':'talkdev','Test':'talk19'}


def available(folder,active,record,counts):
    key=record.stem[len('far_'):]
    conversations=grid(record)
    raw=sorted(z for lane in conversations.values() for z in lane)
    for speaker,lane in sorted(conversations.items()):
        if not re.fullmatch('[a-zA-Z0-9_]+',speaker):
            continue
        sheet=folder/('near_'+key+'_'+speaker+'.TextGrid')
        if not sheet.exists():
            continue
        path=sheet.with_suffix('.pcm')
        labels={(a,b,t) for z in grid(sheet).values() for a,b,_,t in z}
        group=[]
        def collect(group):
            if len(group)<2:
                return
            start,end=group[0][0],group[-1][1]
            length=end-start
            if not 24*16000<=length<=72*16000:
                return
            counts['eligible']+=1
            target=''.join(z[2] for z in group)
            if not 45<=len(letters(target))<=370:
                counts['referenceLength']+=1
                return
            # Headset scoring uses the foreground participant's own labels.
            # Keep real pauses/crosstalk. Bound the cumulative duration of
            # other annotated participants including the intervening pauses.
            overlap=sum(max(0,min(b,end)-max(start,a)) for a,b,t,_ in raw if t!=speaker)
            if 4*overlap>length:
                counts['overlap']+=1
                return
            start=max(0,start-1280)
            end=min(path.stat().st_size//2,end+1280)
            if any(start<hi and lo<end for lo,hi in active[key]):
                counts['shared']+=1
                return
            yield dict(session=key,speaker=speaker,code=key+'-'+speaker+f'@{start}-{end}',file=path.name,
                       start=start,stop=end,expected=target,seconds=(end-start)/16000.,
                       source='AliMeeting headset',turns=len(group),otherSpeech=round(overlap/length,5))
        for a,b,k,s in lane:
            ok=(bool(s) and (a,b,s) in labels and not re.search(r'[<>&#%$*\[\]]',s) and
                not any(a<hi and lo<b for lo,hi in active[key]))
            if group and (not ok or a-group[-1][1]>23200 or b-group[0][0]>72*16000):
                yield from collect(group)
                group=[]
            if ok:
                group.append((a,b,s))
        yield from collect(group)


def build(work,split):
    folder=work/('ali-'+split)
    name=LONG[split]
    source=load(folder/'manifest.json')
    assert source['source']==HASHES[split] and fingerprint(source['items'])==source['key']
    for row in source['items']:
        assert digest(folder/row['local'])==row['sha256']
    active=defaultdict(list)
    for row in data(work,PAIRS[split][0]):
        pad=6400+abs(row['shift'])
        active[row['session']].append((row['start']-pad,row['stop']+pad))
    seen=set()
    labels=set()
    for key in list(DENY)+sum(map(list,PAIRS.values()),[])+(['talkdev'] if split=='Test' else []):
        for row in data(work,key):
            seen.add(row['sha256'])
            labels.add(h(letters(row['expected'])))
    counts=Counter()
    samples=[]
    for path in sorted(folder.glob('far_*.TextGrid')):
        samples.extend(available(folder,active,path,counts))
    samples.sort(key=lambda z:(z['otherSpeech'],h(z['code'])))
    directory=work/name
    directory.mkdir(exist_ok=True)
    records=[]
    for z in samples:
        a,b=z['start'],z['stop']
        if any(a<hi and lo<b for lo,hi in active[z['session']]):
            counts['shared']+=1
            continue
        with (folder/z['file']).open('rb') as f:
            f.seek(a*2)
            pcm=f.read(2*(b-a))
        assert len(pcm)==2*(b-a)
        sha=hashlib.sha256(pcm).hexdigest()
        norm=h(letters(z['expected']))
        if sha in seen or norm in labels:
            counts['duplicate']+=1
            continue
        labels.add(norm)
        seen.add(sha)
        active[z['session']].append((a,b))
        file=directory/(str(len(records))+'.pcm')
        file.write_bytes(pcm)
        records.append(dict(z,audio=name+'/'+file.name,sha256=sha))
    assert len(records)>0
    report=dict(split=split,source=source['source'],n=len(records),sessions=len({z['session'] for z in records}),
                speakers=len({z['speaker'] for z in records}),seconds=sum(z['seconds'] for z in records),
                turns=sum(z['turns'] for z in records),maxOther=max(z['otherSpeech'] for z in records),
                maxSeconds=max(z['seconds'] for z in records),filter=dict(counts),
                manifest=fingerprint(records),reference=fingerprint([z['expected'] for z in records]))
    lock=directory/'summary.json'
    if lock.exists():
        assert load(lock)==report
    save(directory/'manifest.json',records)
    save(lock,report)
    print(name,report,flush=True)


if __name__=='__main__':
    assert __debug__
    p=argparse.ArgumentParser()
    p.add_argument('work',type=Path)
    a=p.parse_args()
    for split in LONG:
        build(a.work,split)
