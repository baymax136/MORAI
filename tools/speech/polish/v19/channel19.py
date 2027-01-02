"""Stream official AliMeeting audio to channel-zero PCM in WORK; discard temporary WAVs."""
import re,shutil,sys,tarfile,tempfile
from pathlib import Path
import soundfile as sf
from field19 import load,save,digest,fingerprint


def unpack(work,kind):
    root=work/('ali-'+kind)
    root.mkdir(exist_ok=True)
    from ali_fetch19 import HASHES,archive as source_file
    file=source_file(work,kind)
    checksum=digest(file)
    assert checksum==HASHES[kind]
    dest=root/'manifest.json'
    if dest.exists():
        old=load(dest)
        if old['source']==checksum and all(digest(root/row['local'])==row['sha256'] for row in old['items']):
            return
    records={}
    with tarfile.open(file,mode='r|gz',bufsize=4*1024*1024) as archive:
        for z in archive:
            if not z.isfile() or not z.name.lower().endswith(('.wav','.textgrid')):
                continue
            side='near' if '_near/' in z.name else 'far' if '_far/' in z.name else None
            assert side and 0<z.size<=1200*1024**2,z.name
            code=Path(z.name).stem
            assert re.fullmatch(r'[A-Za-z0-9-][\w.-]{2,120}',code),code
            is_audio=z.name.lower().endswith('.wav')
            key=side+'_'+code+('.pcm' if is_audio else '.TextGrid')
            assert key not in records,key
            out=root/key
            rec=dict(side=side,code=code,local=key)
            with archive.extractfile(z) as reader:
                if is_audio:
                    with tempfile.TemporaryFile(dir=root,suffix='.wav') as temp:
                        shutil.copyfileobj(reader,temp,1024*1024)
                        assert temp.tell()==z.size
                        temp.seek(0)
                        with sf.SoundFile(temp,'r') as src:
                            assert src.samplerate==16000 and src.channels in (1,8)
                            rec.update(channels=src.channels,frames=len(src))
                            with out.open('wb') as target:
                                for chunk in src.blocks(160000,dtype='int16',always_2d=True):
                                    target.write(chunk[:,0].astype('<i2').tobytes())
                            assert out.stat().st_size==len(src)*2
                else:
                    assert z.size<5*1024**2,z.name
                    out.write_bytes(reader.read())
            rec.update(sha256=digest(out))
            records[key]=rec
            if len(records)%8==0:
                print(kind,len(records),key,flush=True)
    assert len(records)>10
    rows=sorted(records.values(),key=lambda v:v['local'])
    save(dest,dict(source=checksum,items=rows,key=fingerprint(rows)))
    print('finished',kind,len(rows),checksum,fingerprint(rows),flush=True)


if __name__=='__main__':
    assert __debug__
    for kind in sys.argv[2:]:
        assert kind in ('Eval','Test','Headset')
        unpack(Path(sys.argv[1]),kind)
