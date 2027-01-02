"""Previously unused test excerpts. Read source annotations only.

The public SpeechIO material is for evaluation, never adaptation. Its
speaker labels can identify a program rather than an individual. The
earlier meetings used for the close microphone diagnostic remain separate.
Only digests and summary counts are distributed.
"""
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import argparse
import hashlib
import io
import re
import sys

HERE=Path(__file__).resolve().parent
sys.path.extend(str(HERE.parent/k)for k in ('assess19','release19','advance19','quality19','review19'))
sys.path.append(str(HERE.parent.parent/'lite'))
from field19 import data,load,save,digest,h,letters,fingerprint,raw
from pauseclip19 import finish,claim,check
from download import download,verify
import sessions
import rooms

META=HERE/'speechio19.json'
LAST='5cd346dd865ffb3c2160b15b6659d393b99db78e34c0807b8a2f0dc013a50546'
SETS={'chatshow19':('02','09'),'livemix19':('07','16'),'lesson19':('00','08'),'product19':('10','23')}
NEAR='casual19'
PANELS=(*SETS,NEAR)
PER=360
ACCEPT=re.compile(r'[一-鿿，。！？、a-zA-Z０-９0-9·_ ]+')
# Use slots that are very unlikely to match across unrelated media.
# Long subtitle stretches seen in another suite are excluded as well.
def tokens(text):
    s=letters(text)
    if len(s)<14:
        return set()
    return {s[i:i+14] for i in range(len(s)-13)}


def catalog(w,fetch):
    source=load(META)
    assert sorted(source['sets'])==sorted(sum(SETS.values(),()))
    rev=source['rev']
    assert re.fullmatch('[0-9a-f]{40}',rev)
    url='https://huggingface.co/datasets/yuekai/speechio_test/resolve/'+rev+'/'
    root=w/'speechio-test'
    root.mkdir(exist_ok=True)
    files={}
    with ThreadPoolExecutor(4) as pool:
        for key,spec in source['sets'].items():
            assert spec['path']=='SPEECHIO_ASR_ZH000'+key+'/test-00000-of-00001.parquet'
            p=root/(key+'.parquet')
            if fetch:
                download(p,spec,url,pool)
            if not verify(p,spec):
                raise ValueError('Check dataset '+key)
            files[key]=p
    return files


def exclusion(w,parent):
    assert digest(w/'final-lock.json')==LAST
    state,proof=sessions.memory(w,parent,load(sessions.META)['files'])
    keys,signals,times=state
    sequences=set()
    history=load(META)['exclude']
    assert set(sessions.ALL)<=set(history)
    for name in history:
        for row in data(w,name):
            keys.add(h(row['expected']))
            signals.add(row['sha256'])
            sequences.update(tokens(row['expected']))
            if all(k in row for k in ('session','start','stop')):
                times[row['session']].append((row['start']-sessions.GUARD,row['stop']+sessions.GUARD))
    summary=dict(files=len(signals),titles=len(keys),excludedText=fingerprint(sorted(keys)),
                 excludedPCM=fingerprint(sorted(signals)),previousProof=fingerprint(proof),
                 excludedSequences=len(sequences))
    return state,sequences,summary


def public(folder,key,file,state,seen):
    import pyarrow.parquet as pq
    import soundfile
    keys,signals,_=state
    source=pq.ParquetFile(file)
    ranked=[]
    for batch in source.iter_batches(batch_size=256,columns=['segment_id','speaker','text','duration']):
        for item in batch.to_pylist():
            text=item['text']
            if not (2.4<=item['duration']<=20 and 10<=len(letters(text))<=94
                    and ACCEPT.fullmatch(text) and h(text)not in keys and tokens(text).isdisjoint(seen)):
                continue
            ranked.append((h('sample-07/'+key+'/'+item['segment_id']),item['segment_id']))
    assert len(set(z[1] for z in ranked))==len(ranked)
    priority={s:i for i,(_,s)in enumerate(sorted(ranked))}
    selected={}
    for batch in source.iter_batches(batch_size=64,columns=['audio','text','duration','segment_id','speaker']):
        for row in batch.to_pylist():
            order=priority.get(row['segment_id'])
            if order is None:
                continue
            with soundfile.SoundFile(io.BytesIO(row['audio']['bytes']))as audio:
                assert audio.samplerate==16000 and audio.channels==1 and audio.subtype=='PCM_16'
                pcm=audio.read(dtype='int16').astype('<i2').tobytes()
            assert abs(len(pcm)/32000-row['duration'])<.025
            selected[order]=(row['segment_id'],row['speaker'],row['text'],pcm)
    result=[]
    for i,(seg,speaker,text,pcm)in sorted(selected.items()):
        signature=hashlib.sha256(pcm).hexdigest()
        if (signature in signals or h(text)in keys or not tokens(text).isdisjoint(seen)):
            continue
        code='S'+key+'-'+hashlib.sha256(seg.encode()).hexdigest()[:20]
        target=folder/(code+'.pcm')
        if target.exists():
            assert digest(target)==signature
        else:
            target.write_bytes(pcm)
        keys.add(h(text))
        signals.add(signature)
        seen.update(tokens(text))
        band='SpeechIO-'+key
        group=band+'-'+hashlib.sha256(str(speaker).encode()).hexdigest()[:16]
        result.append(dict(code=code,source=band,split='test',expected=text,session=group,
                           speaker=group,seconds=len(pcm)/32000,audio=folder.name+'/'+target.name,
                           sha256=signature,selection=i))
        if len(result)==PER:
            return result
    raise ValueError('Too few disjoint cases '+key+' '+str(len(result)))


def close(w,state,folder):
    by_source=Counter()
    by_voice=Counter()
    choices=[]
    for row in sessions.pool(w,state):
        if row['overlap']>.30:
            continue
        cue=rooms.signal(row)
        if cue<0:
            continue
        choices.append(dict(row,signal=cue))
    out=[]
    for row in sorted(choices,key=lambda u:(u['signal'],u['overlap']>.2,h('near-07/'+u['code']))):
        if by_source[row['session']]>=6 or by_voice[row['speaker']]>=4:
            continue
        case=claim(w,row,state,folder)
        if case:
            out.append(case)
            by_source[row['session']]+=1
            by_voice[row['speaker']]+=1
        if len(out)>=360:
            break
    assert len(out)>=180
    return out


def prepare(w,parent,fetch=False):
    sources=catalog(w,fetch)
    state,fragments,guard=exclusion(w,parent)
    shared=dict(previous=LAST,script=digest(Path(__file__)),source=digest(META),guard=guard)
    for name,keys in SETS.items():
        folder=w/name
        folder.mkdir(exist_ok=True)
        rows=[case for k in keys for case in public(folder,k,sources[k],state,fragments)]
        finish(folder,rows,parts=keys,**shared)
    folder=w/NEAR
    folder.mkdir(exist_ok=True)
    rows=close(w,state,folder)
    finish(folder,rows,**shared)
    check(w,NEAR)
    rows=[v for name in PANELS for v in data(w,name)]
    assert len(rows)==len({r['sha256']for r in rows})==len({h(r['expected'])for r in rows})
    for row in rows:
        raw(w,row)
    print('verified',len(rows),sum(r['seconds']for r in rows),flush=True)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Assertions required')
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('work',type=Path)
    p.add_argument('parent',type=Path)
    p.add_argument('--fetch',action='store_true')
    a=p.parse_args()
    prepare(a.work,a.parent,a.fetch)

