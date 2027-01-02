"""Prepare evaluation clips with deterministic selection and cache only the first ASR pass."""
from pathlib import Path
import sys,json,hashlib,time,io,random,os
HERE=Path(__file__).resolve().parent
sys.path.extend([str(HERE),str(HERE.parent/'tuning19')])
from field19 import letters,save,load,digest,raw,h
import collect_audio as corpus
import pyarrow.parquet as pq
import soundfile as sf

def select(w,key):
    folder=w/('audio'+key)
    folder.mkdir(exist_ok=True)
    source=w/'media'/(key+'.parquet')
    old=load(corpus.META)['sets']
    spec=(old|load(HERE/'origins.json'))[key]
    assert digest(source)==spec['hash']
    if key in old:
        rows=corpus.public(folder,key,source,(set(),set(),{}),set())
    else:
        allowed=[]
        for batch in pq.ParquetFile(source).iter_batches(batch_size=96,columns=['segment_id','duration','text','speaker','audio']):
            for row in batch.to_pylist():
                text=row['text']
                if not (2.4<=row['duration']<=20 and 10<=len(letters(text))<=94 and corpus.ACCEPT.fullmatch(text)):continue
                with sf.SoundFile(io.BytesIO(row['audio']['bytes'])) as audio:
                    assert audio.samplerate==16000 and audio.channels==1
                    x=audio.read(dtype='int16').astype('<i2').tobytes()
                assert abs(len(x)/32000-row['duration'])<.025
                order=hashlib.sha256((key+'-20-eval-'+row['segment_id']).encode()).hexdigest()
                allowed.append((order,text,x))
        seen=set();rows=[]
        for order,text,x in sorted(allowed):
            if h(text) in seen:continue
            seen.add(h(text))
            path=folder/(order[:22]+'.pcm')
            path.write_bytes(x)
            rows.append(dict(expected=text,code=order,seconds=len(x)/32000,audio=path.relative_to(w).as_posix(),sha256=hashlib.sha256(x).hexdigest()))
            if len(rows)>=680:break
    assert len(rows)>=100
    save(folder/'manifest.json',rows)
    print('selected',key,len(rows),round(sum(r['seconds']for r in rows),1),digest(folder/'manifest.json'),flush=True)
    return rows

def draft(w,root,say,keys):
    sys.path[:0]=[str(root),str(root/'model')]
    from language19 import Recognizer
    with Recognizer(say/'runtime-2.2.1',say) as net:
        print(net.backend,flush=True)
        assert 'Vulkan'in net.backend
        for key in keys:
            p=w/('draft'+key+'.json')
            meta=w/('audio'+key)/'manifest.json'
            if not meta.is_file():rows=select(w,key)
            else:rows=load(meta)
            records=load(p) if p.exists() else []
            assert all(z['sha256']==rows[i]['sha256'] for i,z in enumerate(records))
            start=time.monotonic()
            for t in rows[len(records):]:
                pcm=raw(w,t)
                before=time.monotonic()
                x,flags=net.transcribe(pcm)
                records.append(dict(sha256=t['sha256'],text=x,ms=round(1000*(time.monotonic()-before),2),flags=flags))
                if len(records)%50==0 or len(records)==len(rows):
                    save(p,records)
                    print(key,len(records),round(time.monotonic()-start,1),flush=True)
if __name__=='__main__':
    w,root,say=map(Path,sys.argv[1:4]);draft(w,root,say,sys.argv[4:])
