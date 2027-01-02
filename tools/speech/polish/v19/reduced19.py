"""Training-only paired reductions of intact syllables in development speech.

The validation PCM and its labels never pass through this augmentation.
Choose only clearly aligned utterance-internal words for resynthesis.
Use one smooth attenuation and a sequence of short correlated splices.
The training split, source hashes and lexical inventory are inherited
from voicedata19. The encoder receives neither labels nor text.
"""
import argparse,hashlib,time
from pathlib import Path
import numpy as np
from field19 import data,raw,digest,fingerprint,save,load
from voicedata19 import locations,TRAIN
from weights19 import TAPS


def clock(t):
    return t//13*16000+min(15680,(t%13)*1280)


def nearest(point):
    a,b=divmod(max(0,int(round(point))),16000)
    return 13*a+min(13,round(b/1280))


def shrink(signal,rate,hop=192):
    """Shorten a middle interval without resampling voiced harmonics."""
    if not .52<=rate<=.96 or len(signal)<hop*9:
        raise ValueError('Invalid time contraction')
    a=signal.astype(np.float32)
    length=round(len(a)*rate)
    y=np.empty(length,dtype=np.float32)
    y[:2*hop]=a[:2*hop]
    ramp=np.sin((np.arange(hop,dtype='f')+.5)*np.pi/(2*hop))**2
    squares=np.r_[0.,np.cumsum(a.astype(float)**2)]
    prev=0
    tail=len(a)-length
    for i in range(hop,length-2*hop+1,hop):
        anchor=round(i+tail*i/(length-2*hop))
        lo=max(prev+hop//3,anchor-108)
        hi=min(anchor+109,len(a)-2*hop+1,i+tail+1)
        if hi<=lo:
            raise ValueError('Failed correlation search')
        x=y[i:i+hop]
        dots=np.correlate(a[lo:hi+hop-1],x,'valid')
        power=squares[lo+hop:hi+hop]-squares[lo:hi]+hop*4
        similarity=dots/np.sqrt(power*(x@x+hop*4))
        prev=lo+int(np.argmax(similarity-.08*((np.arange(lo,hi)-anchor)/108)**2))
        y[i:i+hop]=x*(1.-ramp)+a[prev:prev+hop]*ramp
        y[i+hop:i+hop*2]=a[prev+hop:prev+hop*2]
    # Also align the right edge to its exact location in the original file.
    k=i+hop
    y[k:k+hop]=y[k:k+hop]*(1-ramp)+a[k+tail:k+tail+hop]*ramp
    y[k+hop:]=a[k+hop+tail:]
    return y


def choice(row):
    i,h,role,frames,labels=row
    if role!='train':
        return
    opts=[j for j,(_,t,quality,_,_)in enumerate(labels)if quality==2 and 4<t<frames-5]
    if not opts:
        return
    seed=hashlib.sha256(('reduced19:'+h).encode()).digest()
    target=opts[int.from_bytes(seed[:4],'little')%len(opts)]
    middle=clock(labels[target][1])
    width=round(16*(310+seed[4]*.56))
    start=middle-width//2
    return target,start,start+width,round(.55+seed[5]*.0014,5),round(.29+seed[6]*.0026,5),160+seed[7]%56


def render(pcm,plan):
    target,a,b,ratio,gain,hop=plan
    x=np.frombuffer(pcm,dtype='<i2')
    assert 0<a<b<len(x)
    reduced=shrink(x[a:b],ratio,hop)
    fade=min(720,len(reduced)//4)
    level=np.minimum(np.arange(len(reduced)),np.arange(len(reduced))[::-1])
    level=.5-.5*np.cos(np.pi*np.clip(level/fade,0,1))
    y=reduced*(1-level*(1.-gain))
    return np.concatenate((x[:a],np.rint(y).clip(-32768,32767).astype('<i2'),x[b:])).tobytes()


def shifted(labels,plan,length):
    target,a,b,ratio,gain,hop=plan
    n=round((b-a)*ratio)
    moves=[]
    for i,(k,t,quality,_,_)in enumerate(labels):
        orig=clock(t)
        point=(orig if orig<a else a+(orig-a)*n/(b-a)if orig<b else orig+n-(b-a))
        q=max(0,min(nearest(point),length-1))
        moves.append([k,q,quality,0,int(i==target)])
    return moves


def proof(work,records,panel):
    return dict(code=digest(Path(__file__)),encoder=digest(Path(__file__).with_name('encoder19.py')),
                labels=digest(work/'wordpath/registry.json'),levels=list(TAPS),
                rows=fingerprint(records[panel]),panel=panel)


def check(work,records,panel,verify=True):
    path=work/'reduced'/(panel+'.fp16')
    doc=load(path.with_suffix('.json'))
    assert doc['proof']==proof(work,records,panel)
    if verify:
        assert doc['hash']==digest(path)
    used=doc['records']
    assert doc['samples']==fingerprint(used)
    known={z[1]:z for z in records[panel] if choice(z)}
    assert len(known)==len(used)==len(set(r[0] for r in used))
    offset=0
    rows=[]
    for sha,length,y,plan,wave in used:
        origin=known[sha]
        assert origin[2]=='train' and list(choice(origin))==plan
        assert 0<length<=origin[3] and len(wave)==64 and shifted(origin[-1],plan,length)==y
        rows.append((path,offset,length,y))
        offset+=length
    assert offset*10240==path.stat().st_size
    return rows,doc


def make(work,records,tower,panel):
    source,tag=(work/panel,TRAIN[0])if panel=='extension'else(work,panel)
    path=work/'reduced'/(panel+'.fp16')
    path.parent.mkdir(exist_ok=True)
    if path.with_suffix('.json').is_file():
        check(work,records,panel)
        print('cached',panel,flush=True)
        return
    rows=data(source,tag)
    samples=[v for v in records[panel] if choice(v)]
    dest=path.with_suffix('.part')
    start=time.monotonic()
    out=[]
    with dest.open('wb')as f:
        for q in range(0,len(samples),12):
            items=samples[q:q+12]
            audio=[]
            for i,sha,role,_,_ in items:
                assert role=='train' and rows[i]['sha256']==sha
            for z in items:
                audio.append(render(raw(source,rows[z[0]]),choice(z)))
            features=tower.batch(audio)
            for z,pcm,x in zip(items,audio,features,strict=True):
                block=x.cpu().numpy()
                assert block.dtype=='float16' and block.shape[1:]==(5,1024)
                f.write(block.tobytes())
                plan=choice(z)
                out.append([z[1],len(x),shifted(z[-1],plan,len(x)),list(plan),hashlib.sha256(pcm).hexdigest()])
            if q%480==0:
                print(panel,q,len(samples),round(time.monotonic()-start,1),flush=True)
    dest.replace(path)
    save(path.with_suffix('.json'),dict(proof=proof(work,records,panel),samples=fingerprint(out),
                                       records=out,hash=digest(path)))
    print('ready',panel,len(out),round(time.monotonic()-start,1),flush=True)


if __name__=='__main__':
    assert __debug__
    p=argparse.ArgumentParser()
    p.add_argument('work',type=Path)
    p.add_argument('parent',type=Path)
    p.add_argument('models',type=Path)
    args=p.parse_args()
    from encoder19 import torch,Acoustic
    torch.set_num_threads(2)
    torch.cuda.set_per_process_memory_fraction(.30)
    records,_=locations(args.work,args.parent)
    tower=Acoustic(args.models,levels=TAPS)
    for tag in TRAIN:
        make(args.work,records,tower,tag)

