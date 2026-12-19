"""Deterministic room-response, background noise and level augmentations. Training side only."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import hashlib,sys,time
import numpy as np
from scipy.signal import fftconvolve,lfilter
from field19 import data,digest,raw,load,save,fingerprint
from audio18 import checked,MAX_PCM

PANELS=('speech19','fleurstrain','foreigntrain','aishelltrain')
SEED=190812


def augment(work,r):
    gen=np.random.default_rng(SEED+int(r['sha256'][:12],16))
    s=np.frombuffer(checked(raw(work,r)),'<i2').astype(np.float32)
    s-=np.mean(s)
    speed=gen.uniform(.914,1.139)
    start=gen.integers(400,4680)
    end=gen.integers(960,4100)
    if start+len(s)/speed+end>MAX_PCM//2:
        speed=len(s)/(MAX_PCM//2-start-end)
    s=np.interp(np.arange(int(len(s)/speed))*speed,np.arange(len(s)),s).astype(np.float32)
    rms=max(np.mean(s*s)**.5,1.)
    s=np.pad(s/rms,(start,end))
    n=len(s)
    # Simulate turning away from the microphone for a part of a phrase.
    focus=gen.integers(0,5)
    if focus:
        transition=int(gen.integers(500,2300))
        length=int(gen.uniform(.16,.48)*n)
        left=(0 if focus==1 else n-length if focus==2 else gen.integers(n-length))
        time=np.arange(n)
        envelope=np.clip(1+np.minimum(time-left,left+length-time)/transition,0,1)
        s*=1-envelope*(1-gen.uniform(.09,.42))
    if gen.random()<.87:
        tail=int(16000*gen.uniform(.095,.54))
        taps=np.arange(tail)
        impulse=gen.standard_normal(tail).astype(np.float32)*np.exp(-6.908*taps/tail)
        impulse[:gen.integers(65,290)]=0.
        impulse/=max(np.linalg.norm(impulse),.01)
        impulse*=gen.uniform(.12,.85)
        impulse[gen.integers(28,320)]+=gen.uniform(-.38,.38)
        impulse[0]=1
        s=fftconvolve(s,impulse.astype(np.float32),mode='full')[:n]
    # Non-speech, procedurally generated ambient bed with occasional amplitude modulation.
    noise=gen.standard_normal(n).astype(np.float32)
    noise=lfilter([1.],[1.,-gen.uniform(.35,.97)],noise)
    noise/=max(np.std(noise),.001)
    level=10.**(-gen.uniform(13,33)/20.)
    noise*=level
    if gen.random()<.36:
        noise+=level*.7*np.sin(np.arange(n)*(np.pi/8000)*gen.choice([50.,60.,100.,120.,240.]))
    s+=noise.astype(np.float32)
    if gen.random()<.27:
        s=lfilter([.35],[1.,-.65],s)
    gain=min(gen.uniform(430.,5500.),32000./max(1.,np.max(np.abs(s))))
    return checked(np.round(s*gain).clip(-32000,32000).astype('<i2').tobytes())


def build(work,name,acoustic):
    if name not in PANELS:
        raise ValueError(name)
    rows=data(work,name)
    folder=work/'rooms'
    layer=folder/'layers'
    layer.mkdir(exist_ok=True,parents=True)
    target=layer/(name+'.fp16')
    meta=target.with_suffix('.json')
    manifest=folder/name/'manifest.json'
    info=dict(augmentation=digest(Path(__file__)),encoder=digest(Path(__file__).with_name('encoder19.py')),
              levels=list(acoustic.levels),order='frames,tap,channel',
              originals=fingerprint([r['sha256'] for r in rows]),seed=SEED)
    if meta.is_file() and target.is_file() and manifest.is_file():
        head=load(meta)
        if (all(head.get(k)==v for k,v in info.items()) and head['hash']==digest(target)
                and head['source']==fingerprint([z['sha256'] for z in load(manifest)])):
            print('cached',name,len(rows),flush=True)
            return
    started=time.perf_counter()
    sizes=[]
    bank=[]
    def generate(r):
        return augment(work,r)
    with ThreadPoolExecutor(max_workers=5) as pool,target.open('wb') as stream:
        for offset in range(0,len(rows),144):
            # Bounded batches, never cache augmented waveforms.
            part=rows[offset:offset+144]
            gen=iter(pool.map(generate,part))
            for i in range(0,len(part),12):
                group=part[i:i+12]
                blob=[next(gen) for _ in group]
                batch=acoustic.batch(blob)
                for r,wave,feat in zip(group,blob,batch,strict=True):
                    a=feat.cpu().contiguous().numpy()
                    assert a.dtype==np.float16 and a.shape[1:]==(len(acoustic.levels),1024)
                    stream.write(a.tobytes())
                    sizes.append(len(a))
                    key=hashlib.sha256(wave).hexdigest()
                    bank.append(dict(r,sha256=key,originalSha=r['sha256'],audio=None))
            if offset%720==0 or len(bank)==len(rows):
                print(name,len(bank),round(time.perf_counter()-started,1),flush=True)
    assert target.stat().st_size==sum(sizes)*2*1024*len(acoustic.levels)
    save(manifest,bank)
    save(meta,dict(info,source=fingerprint([z['sha256'] for z in bank]),lengths=sizes,hash=digest(target)))


if __name__=='__main__':
    assert __debug__
    from encoder19 import Acoustic,torch
    torch.set_num_threads(3)
    w,models=map(Path,sys.argv[1:3])
    acoustic=Acoustic(models)
    for name in PANELS:
        build(w,name,acoustic)
