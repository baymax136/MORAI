"""Pinned real speech. Select on audio metadata and reference length, never decoder results."""
from collections import Counter
import hashlib
import io,json,re,random,sys,unicodedata
from pathlib import Path
import numpy as np
import pyarrow.parquet as pq
import soundfile as sf

from corpus17 import HELD,check,blocked,h,manifest,training
from corpus15 import BLOCKS
from sources19 import PACKS
from bench17 import fingerprint,letters
from corpus_text import AISHELL

SEED=1901218
NEW=('meeting19','net19','read19')
ORIGINAL=('archive',)
TRAIN=('speech19',)
DEV=('dev19',)


def load(p):
    return json.loads(p.read_text('utf8'))


def save(p,value):
    p.parent.mkdir(exist_ok=True,parents=True)
    pending=p.with_suffix('.pending')
    pending.write_text(json.dumps(value,ensure_ascii=False,indent=2),'utf8')
    pending.replace(p)


def digest(file):
    with file.open('rb') as f:
        return hashlib.file_digest(f,'sha256').hexdigest()


def data(work,panel):
    if panel=='archive':
        rows=load(work/'drafts18.json')
        assert len(rows)==1100
        return [dict(z,source=z['panel'],audio=z['panel']+'/'+z['code']+'.pcm') for z in rows]
    return load(work/panel/'manifest.json')


def raw(work,r):
    path=(work/r['audio']).resolve(strict=True)
    if not path.is_relative_to(work.resolve()) or path.suffix!='.pcm':
        raise ValueError('Invalid clip path')
    pcm=path.read_bytes()
    if hashlib.sha256(pcm).hexdigest()!=r['sha256'] or not len(pcm)%2==0 or not pcm:
        raise ValueError('Invalid clip')
    return pcm


def samples(blob):
    audio,sr=sf.read(io.BytesIO(blob),dtype='float32')
    assert audio.ndim==1 and 8000<=sr<=48000 and np.isfinite(audio).all()
    if sr!=16000:
        from scipy.signal import resample_poly
        audio=resample_poly(audio,16000,sr)
    return np.rint(audio*32768).clip(-32768,32767).astype('<i2').tobytes()


def write_rows(work,name,rows,paths):
    dest=work/name
    dest.mkdir(exist_ok=True)
    wanted={(z['shard'],z['idx']):z for z in rows}
    assert len(wanted)==len(rows)
    for part,file in paths.items():
        parquet=pq.ParquetFile(file)
        ids=sorted(i for k,i in wanted if k==part)
        start=0
        for j in range(parquet.num_row_groups):
            n=parquet.metadata.row_group(j).num_rows
            picks=[i for i in ids if start<=i<start+n]
            if picks:
                table=parquet.read_row_group(j,columns=['audio'])
                for i in picks:
                    row=wanted[part,i]
                    pcm=samples(table.slice(i-start,1).to_pylist()[0]['audio']['bytes'])
                    assert 7680<=len(pcm)<=19*32000,(name,i,len(pcm))
                    row.update(sha256=hashlib.sha256(pcm).hexdigest(),seconds=len(pcm)/32000.,
                               audio=name+'/'+part+'-'+str(i)+'.pcm')
                    (work/row['audio']).write_bytes(pcm)
                del table
            start+=n
        assert start==parquet.metadata.num_rows
    assert len(rows)==len({r['sha256'] for r in rows})
    assert len(rows)==len({h(r['expected']) for r in rows})
    save(dest/'manifest.json',rows)
    print(name,len(rows),round(sum(r['seconds'] for r in rows),2),
          fingerprint([(r['sha256'],r['code'],r['expected']) for r in rows]),flush=True)


def speech(work):
    # Use the existing training side of ASCEND. No held speaker, no test or validation file.
    paths={}
    rows=[]
    excluded=blocked()
    seen=set()
    for j,(_,key) in enumerate(BLOCKS):
        part=f'H{j}-'
        f=paths[part]=work/f'conversation-{j}.parquet'
        check(f,key)
        source=pq.read_table(f,columns=['original_speaker_id','language','duration','transcription'])
        for i,a in enumerate(source.to_pylist()):
            if a['original_speaker_id'] in HELD or a['language']!='zh' or not 1.35<=a['duration']<=15:
                continue
            s=re.sub(r'\s+','',a['transcription'])
            code=part+str(i)
            if code in excluded or not re.fullmatch(r'[一-鿿]{7,88}',s) or h(s) in seen:
                continue
            seen.add(h(s))
            rows.append(dict(source='ASCEND-train',code=code,shard=part,idx=i,expected=s,
                             speaker=a['original_speaker_id']))
    random.Random(SEED).shuffle(rows)
    write_rows(work,'speech19',rows,paths)


def wenet(work,name,parts,excluded,quota,seed):
    paths={}
    pools=[[],[],[]]
    for part in parts:
        path=paths[part]=work/(part+'.parquet')
        check(path,PACKS[part][-1])
        key='utt_id' if part=='dev' else 'sid'
        table=pq.read_table(path,columns=['text','begin_time','end_time',key])
        for i,a in enumerate(table.to_pylist()):
            s=unicodedata.normalize('NFKC',a['text'].strip())
            if not (1.6<=a['end_time']-a['begin_time']<=17.8 and
                    re.fullmatch(r'[一-鿿a-zA-Z0-9 ]+',s) and 8<=len(letters(s))<=90):
                continue
            band=int(len(letters(s))>=20)+int(len(letters(s))>=36)
            pools[band].append(dict(source='WenetSpeech-'+part,code=a[key],shard=part,idx=i,
                                     expected=s,band=band))
    rng=random.Random(seed)
    chosen=[]
    for pool,n in zip(pools,quota,strict=True):
        rng.shuffle(pool)
        for row in pool:
            key=h(row['expected'])
            if key in excluded:
                continue
            excluded.add(key)
            chosen.append(row)
            n-=1
            if not n:
                break
        assert n==0,n
    rng.shuffle(chosen)
    write_rows(work,name,chosen,paths)


def read19(work,excluded):
    p=work/'aishell1.parquet'
    check(p,AISHELL['hash'])
    items=pq.read_table(p,columns=['text','file_name','duration']).to_pylist()
    order=list(range(len(items)))
    random.Random(SEED+4).shuffle(order)
    choices=Counter()
    rows=[]
    for i in order:
        row=items[i]
        test,spk,file=row['file_name'].split('/')
        assert test=='test'
        if choices[spk]>=20 or not 2<=row['duration']<=15:
            continue
        s=''.join(row['text'].split())
        if not 11<=len(s)<=48 or h(s) in excluded:
            continue
        choices[spk]+=1
        excluded.add(h(s))
        rows.append(dict(source='AISHELL-1',idx=i,shard='aishell1',code=Path(file).stem,
                         speaker=spk,expected=s))
    assert len(rows)==400 and len(choices)==20
    write_rows(work,'read19',rows,{'aishell1':p})


def new(work):
    from corpus18 import HISTORY,NEW as previous
    excluded=training(work)
    for name in ('speech19','dev19','read-test')+tuple(HISTORY)+previous:
        for r in manifest(work,name):
            excluded.update(h(r[k]) for k in ('expected','original') if k in r)
    for i in range(4):
        for r in manifest(work/'holdout'/str(i),'session17'):
            excluded.update([h(r['original']),h(r['expected'])])
    wenet(work,'meeting19',['meeting'],excluded,[200,300,500],SEED+2)
    wenet(work,'net19',['net0','net1'],excluded,[200,300,500],SEED+3)
    read19(work,excluded)
    check_sets(work)


def check_sets(work):
    grouped={k:manifest(work,k) for k in TRAIN+DEV+NEW}
    rows=[r for part in grouped.values() for r in part]
    assert len(rows)==len({z['sha256'] for z in rows})==len({h(z['expected']) for z in rows})
    from corpus18 import HISTORY,NEW as previous
    prior={r['sha256'] for k in tuple(HISTORY)+previous for r in manifest(work,k)}
    prior.update(r['sha256'] for i in range(4) for r in manifest(work/'holdout'/str(i),'session17'))
    assert len(prior)==1196
    assert not prior.intersection(z['sha256'] for z in rows)
    meta={}
    for name,group in grouped.items():
        for z in group:
            raw(work,z)
        meta[name]=dict(n=len(group),seconds=sum(z['seconds'] for z in group),letters=sum(len(letters(z['expected'])) for z in group),
                        audio=fingerprint([z['sha256'] for z in group]),refs=fingerprint([z['expected'] for z in group]),
                        rows=fingerprint([(z['sha256'],z['code'],z['expected']) for z in group]),
                        band=Counter(z.get('band','other') for z in group))
    save(work/'field19.json',meta)


if __name__=='__main__':
    assert __debug__
    work=Path(sys.argv[1])
    for task in sys.argv[2:]:
        if task=='speech':
            speech(work)
        elif task=='dev':
            denied={h(z['expected']) for z in manifest(work,'speech19')}
            wenet(work,'dev19',['dev'],denied,[90,150,240],SEED+1)
        elif task=='new':
            new(work)
        elif task=='check':
            check_sets(work)
        else:
            raise ValueError(task)

