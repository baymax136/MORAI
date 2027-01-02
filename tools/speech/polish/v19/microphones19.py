"""Read a fixed prefix of the official AliMeeting array archive for extra QA.

The range limit is fixed before any ASR runs. Retain channel zero of complete
WAV members only. Use the existing headset labels for the matching sessions.
Never extract filenames or arbitrary paths supplied by the archive.
"""
from pathlib import Path
import hashlib,re,time,sys,tarfile,tempfile,shutil
import requests
import soundfile as sf
from ali_fetch19 import ROOT
from field19 import load,save,digest,fingerprint

ORIGIN=ROOT+'Train_Ali_far.tar.gz'
SIZE=78639309701
ETAG='B5C1C3F463D4D0393241F7A11C3E303F-7500'
CRC='7416259116226311466'
FIRST='e2c81c05b6703c8297abe5654b7edbad8152544023d3033d6df2cd952497dcfe'
PREFIX_SHA='fecd238b4084d106f716bb6abb78782761b09d5bf0bd70368d5b2508f710bb08'
WAV_KEYS='898a4565dafbd9b37bac4f236262c6c99e09214f3866f840c2876ebbcc6f8177'
MIB=1024**2
LIMIT=8192*MIB


def collect(root):
    file=root/'array.gz.part'
    t0=time.monotonic()
    attempts=0
    while (lo:=file.stat().st_size if file.exists() else 0)<LIMIT:
        end=min(LIMIT,lo+256*MIB)-1
        try:
            with requests.get(ORIGIN,headers={'Range':f'bytes={lo}-{end}','If-Match':f'"{ETAG}"'},
                              stream=True,timeout=(12,60)) as r:
                r.raise_for_status()
                assert r.status_code==206 and r.headers['ETag'].strip('"')==ETAG
                assert r.headers.get('x-oss-hash-crc64ecma',CRC)==CRC
                assert r.headers['Content-Range']==f'bytes {lo}-{end}/{SIZE}'
                with file.open('ab') as out:
                    for b in r.iter_content(MIB):
                        out.write(b)
                    assert out.tell()==end+1
                attempts=0
            print('range',end+1,round(time.monotonic()-t0,2),flush=True)
        except requests.RequestException:
            attempts+=1
            if attempts>=7:
                raise
            time.sleep(min(12,attempts*2))
    assert file.stat().st_size==LIMIT
    with file.open('rb') as f:
        assert hashlib.sha256(f.read(8*MIB)).hexdigest()==FIRST
    return file


def extract(work):
    root=work/'extra-array'
    root.mkdir(exist_ok=True)
    dest=root/'source.json'
    if dest.exists():
        old=load(dest)
        assert old['origin']==ORIGIN and old['limit']==LIMIT and old['etag']==ETAG
        assert old['keys']==WAV_KEYS and old['sha']==PREFIX_SHA
        assert old['keys']==fingerprint(old['rows']) and all(digest(root/z['name'])==z['hash'] for z in old['rows'])
        return old
    file=collect(root)
    rows=[]
    known=set()
    with file.open('rb') as source:
        try:
            with tarfile.open(fileobj=source,mode='r|gz',bufsize=4*MIB) as parts:
                for item in parts:
                    if not item.isfile() or not item.name.endswith('.wav'):
                        continue
                    m=re.fullmatch(r'Train_Ali_far/audio_dir/((R\d+_M\d+)_MS\d+)\.wav',item.name)
                    assert m and m[2] not in known and item.size<1200*MIB
                    destfile=root/('far_'+m[1]+'.pcm')
                    with parts.extractfile(item) as stream,tempfile.TemporaryFile(dir=root,suffix='.wav') as temp:
                        shutil.copyfileobj(stream,temp,MIB)
                        assert temp.tell()==item.size
                        temp.seek(0)
                        with sf.SoundFile(temp) as wav,destfile.open('wb') as f:
                            assert wav.samplerate==16000 and wav.channels==8 and wav.subtype=='PCM_16'
                            for block in wav.blocks(160000,dtype='int16',always_2d=True):
                                f.write(block[:,0].astype('<i2').tobytes())
                            assert f.tell()==len(wav)*2
                    known.add(m[2])
                    rows.append(dict(name=destfile.name,session=m[2],hash=digest(destfile),length=destfile.stat().st_size//2))
                    print('array',len(rows),m[2],flush=True)
        except (tarfile.ReadError,EOFError):
            if source.tell()!=LIMIT:
                raise
    assert len(rows)>=15 and len(rows)==len(known)
    doc=dict(origin=ORIGIN,etag=ETAG,limit=LIMIT,sha=digest(file),keys=fingerprint(rows),rows=rows)
    assert doc['sha']==PREFIX_SHA and doc['keys']==WAV_KEYS
    print('sessions',len(rows),doc['sha'],doc['keys'],flush=True)
    save(dest,doc)
    return doc


if __name__=='__main__':
    assert __debug__
    extract(Path(sys.argv[1]))
