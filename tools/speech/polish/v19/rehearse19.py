"""Additional microphone views for the training and validation dates only.

Read the other seven AISHELL-4 train channels at known synchronized sample
positions. No interval is appended, omitted, repeated or cut for augmentation.
The model gets only a single channel at a time.
"""
from itertools import groupby
import argparse,hashlib,time
from pathlib import Path
import numpy as np
import soundfile as sf
from field19 import save,load,digest,data,fingerprint
from download import verify
from practice19 import VALID_DAYS

SEED=19123048


def channel(work,rows):
    specs=load(Path(__file__).with_name('practice19.json'))
    files={Path(v['path']).name:v for v in specs['files']}
    for key,entries in groupby(rows,lambda r:r['file']):
        path=work/'practice19'/(key+'.flac')
        spec=files[path.name]
        assert spec['path'].startswith('train_') and verify(path,spec)
        with sf.SoundFile(path) as stream:
            assert stream.channels==8 and stream.samplerate==16000
            for row in entries:
                assert row['source']=='AISHELL-4-train'
                assert (row['day'] in VALID_DAYS)==(row['split']=='validation')
                gen=np.random.default_rng(SEED+int(row['sha256'][:12],16))
                stream.seek(row['start'])
                frame=stream.read(row['stop']-row['start'],dtype='int16')
                assert hashlib.sha256(frame[:,0].astype('<i2').tobytes()).hexdigest()==row['sha256']
                mic=int(gen.integers(1,8))
                s=frame[:,mic].astype('f4')
                # Alternate native pace, slight compression and slowing down.
                speed=float(gen.choice([.895,.94,.97,1.,1.,1.031,1.064,1.105,1.145]))
                pad=int(gen.integers(200,5900))
                last=int(gen.integers(360,3410))
                t=np.arange(len(s))
                s=np.interp(np.arange(round(len(s)/speed))*speed,t,s)
                gain=min(31000./max(1.,np.max(np.abs(s))),2.**gen.uniform(-.65,1.75))
                s=np.rint(np.pad(s*gain,(pad,last))).clip(-32000,32000).astype('<i2')
                wave=s.tobytes()
                yield wave,dict(row,sha256=hashlib.sha256(wave).hexdigest(),audio=None,microphone=mic,
                                speed=speed,originalSha=row['sha256'],seconds=len(wave)/32000.,
                                lead=pad,trail=last)


def build(work,models):
    from encoder19 import Acoustic,torch
    torch.set_num_threads(3)
    model=Acoustic(models)
    source='conference19'
    folder=work/'microphone'
    folder.mkdir(exist_ok=True)
    file=folder/'layers'/(source+'.fp16')
    file.parent.mkdir(exist_ok=True)
    meta=file.with_suffix('.json')
    manifest=folder/source/'manifest.json'
    rows=data(work,source)
    initial=dict(encoder=digest(Path(__file__).with_name('encoder19.py')),levels=list(model.levels),
                 recipe=digest(Path(__file__)),order='frames,tap,channel',seed=SEED,
                 originals=fingerprint([v['sha256']for v in rows]))
    if file.is_file() and meta.is_file() and manifest.is_file():
        info=load(meta)
        if (all(info.get(k)==v for k,v in initial.items()) and info['hash']==digest(file)
                and info['source']==fingerprint([v['sha256']for v in load(manifest)])):
            print('cached',len(rows))
            return
    waves=channel(work,rows)
    prepared=[]
    lengths=[]
    t0=time.monotonic()
    with file.with_suffix('.partial').open('wb') as stream:
        for offset in range(0,len(rows),12):
            part=[next(waves) for _ in range(min(len(rows)-offset,12))]
            batch=model.batch([s for s,r in part])
            for a,(s,r) in zip(batch,part,strict=True):
                arr=a.contiguous().cpu().numpy()
                assert arr.shape[1:]==(len(model.levels),1024) and arr.dtype==np.float16
                stream.write(arr.tobytes())
                lengths.append(len(arr))
                prepared.append(r)
            if offset%600==0 or len(prepared)==len(rows):
                print('microphone',len(prepared),round(time.monotonic()-t0,2),flush=True)
        assert next(waves,None) is None
    assert len({v['sha256'] for v in prepared})==len(rows)
    file.with_suffix('.partial').replace(file)
    assert file.stat().st_size==sum(lengths)*2048*len(model.levels)
    save(manifest,prepared)
    save(meta,dict(**initial,source=fingerprint([z['sha256'] for z in prepared]),lengths=lengths,hash=digest(file)))


if __name__=='__main__':
    assert __debug__
    cli=argparse.ArgumentParser()
    cli.add_argument('work',type=Path)
    cli.add_argument('models',type=Path)
    args=cli.parse_args()
    build(args.work,args.models)

