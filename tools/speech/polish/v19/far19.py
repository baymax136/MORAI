"""Natural multi-turn stress sets from uninterrupted channel 0. No inserted silence."""
import sys,random,re,hashlib
from collections import Counter
from pathlib import Path
import numpy as np
import soundfile as sf
from field19 import data,h,letters,save,load,fingerprint,SEED,NEW,DEV,TRAIN
from download import verify

PANELS=('hall19','overlap19')
DEVROOM='M_R003'


def grid(file):
    text=file.read_text('utf8')
    turns=[]
    speakers=re.split(r'item \[[0-9]+\]:',text)[1:]
    for spk,body in enumerate(speakers):
        rows=re.findall(r'xmin\s*=\s*([\d.]+)\s+xmax\s*=\s*([\d.]+)\s+text\s*=\s*"([^"]*)"',body)
        assert len(rows)==int(re.search(r'intervals: size = (\d+)',body)[1])
        for a,b,y in rows:
            y=y.replace('<sil>','').strip()
            if not y:
                continue
            left,right=(round(float(x)*16000) for x in (a,b))
            if right>left:
                turns.append((left,right,spk,y))
    return sorted(turns)


def groups(turns):
    # An overlap cluster is indivisible. Do not splice, mix or drop any recorded words.
    clusters=[]
    end=-1
    for t in turns:
        if t[0]>=end:
            clusters.append([])
        clusters[-1].append(t)
        end=max(end,t[1])
    pack=[]
    for c in clusters:
        if pack and (c[0][0]-end>1.3*16000 or max(z[1] for z in c)-pack[0][0]>17.5*16000):
            yield pack
            pack=[]
        pack+=c
        end=max(z[1] for z in c)
    if pack:
        yield pack


def candidates(file):
    turns=grid(file)
    spans=list(groups(turns))
    for i,part in enumerate(spans):
        a,b=part[0][0],max(z[1] for z in part)
        if not 4<=float(b-a)/16000<=17.5:
            continue
        overlap=0
        edge=a
        for l,r,spk,text in part:
            overlap+=max(0,min(edge,r)-l)
            edge=max(edge,r)
        left=max(z[1] for z in spans[i-1]) if i else 0
        right=spans[i+1][0][0] if i+1<len(spans) else b
        # Split any available pause between neighbors. No overlapping crops.
        start=a-min((a-left)//2,2400)
        stop=b+min((right-b)//2,2400)
        assert 0<=start<=a<b<=stop
        y=''.join(x[-1] for x in part)
        if re.search(r'[<>&#%$]',y) or not 16<=len(letters(y))<=98:
            continue
        category='hall' if overlap==0 else 'overlap' if overlap>=.32*16000 else None
        if category is None:
            continue
        yield dict(source='AISHELL-4',code=f'{file.stem}@{start}-{stop}',file=file.stem,expected=y,
                   category=category,intervals=len(part),voices=len({z[2] for z in part}),
                   seconds=(stop-start)/16000,overlap=overlap/16000,start=start,stop=stop)


def select(work):
    spec=load(Path(__file__).with_name('far19.json'))
    files={file['path']:file for file in spec['files']}
    pools={'fardev':[],'overlap19':[],'hall19':[]}
    for key,meta in files.items():
        if not key.endswith('.TextGrid'):
            continue
        path=work/'far19'/Path(key).name
        assert verify(path,meta)
        for row in candidates(path):
            name='fardev' if row['file'].startswith(DEVROOM) else row['category']+'19'
            pools[name].append(row)
    return pools


def build(work,names):
    from corpus17 import training
    deny=training(work)
    wave=set()
    for k in TRAIN+DEV+NEW+('switch19','switchdev','archive','fleurstrain','foreigntrain','aishelltrain'):
        for row in data(work,k):
            deny.add(h(row['expected']))
            wave.add(row['sha256'])
    sets=select(work)
    result={}
    for name,pool in sets.items():
        random.Random(SEED+7).shuffle(pool)
        part=[]
        for row in pool:
            if h(row['expected']) in deny:
                continue
            deny.add(h(row['expected']))
            part.append(row)
        if name not in names:
            continue
        root=work/name
        root.mkdir(exist_ok=True)
        for session in sorted({z['file'] for z in part}):
            file=work/'far19'/(session+'.flac')
            meta=next(z for z in load(Path(__file__).with_name('far19.json'))['files'] if z['path'].endswith(file.name))
            assert verify(file,meta)
            with sf.SoundFile(file) as src:
                assert src.samplerate==16000 and src.channels==8
                for row in sorted((z for z in part if z['file']==session),key=lambda z:z['start']):
                    a,b=row['start'],row['stop']
                    assert 0<=a<b<=len(src)
                    src.seek(a)
                    pcm=src.read(b-a,dtype='int16')[:,0].astype('<i2').tobytes()
                    assert len(pcm)==2*(b-a)
                    sha=hashlib.sha256(pcm).hexdigest()
                    assert sha not in wave
                    wave.add(sha)
                    row.update(sha256=sha,audio=name+'/'+row['code']+'.pcm')
                    (work/row['audio']).write_bytes(pcm)
        save(root/'manifest.json',part)
        meta=dict(n=len(part),seconds=sum(z['seconds'] for z in part),letters=sum(len(letters(z['expected'])) for z in part),
                    audio=fingerprint([z['sha256'] for z in part]),refs=fingerprint([z['expected'] for z in part]),
                    rows=fingerprint([(z['sha256'],z['code'],z['expected']) for z in part]),voices=Counter(z['voices'] for z in part))
        print(name,len(part),round(meta['seconds'],1),meta['rows'],flush=True)
        save(root/'summary.json',meta)


if __name__=='__main__':
    assert __debug__
    work=Path(sys.argv[1])
    if sys.argv[2:] and sys.argv[2]=='count':
        for k,v in select(work).items():
            print(k,len(v),sum(t['seconds'] for t in v),Counter(z['voices'] for z in v))
    else:
        build(work,sys.argv[2:] or ('fardev',)+PANELS)
