"""Probe the early reader on previously opened panels, in original PCM order.

Output only to a private scratch area. No held-out request or panel can
enter development tuning through this tool.
"""
import sys,time,torch
from pathlib import Path
from safetensors.torch import load_file
from field19 import digest,fingerprint,data,raw,save,load
from phoneread19 import CONFIG,LEVELS,Early
from clockdev19 import DEV
from encoder19 import Acoustic
import numpy as np

DIM=CONFIG['phones']+CONFIG['characters']


def head(folder):
    info=load(folder/'train.json')
    assert info['weights']==digest(folder/'early.safetensors') and info['config']==CONFIG
    model=Early(**CONFIG)
    model.load_state_dict(load_file(folder/'early.safetensors'))
    return model.cuda().eval(),info['weights']


def prior(work,bank,k,modelsha,rows):
    if k not in DEV:raise ValueError('Not a development panel')
    path=work/bank/(k+'.fp16')
    evidence=dict(panel=k,weights=modelsha,count=len(rows),features=LEVELS,
                  pcm=fingerprint([z['sha256']for z in rows]),
                  script={n:digest(Path(__file__).with_name(n+'.py'))for n in ('phoneread19','phoneprobe19','encoder19')})
    evidence['features']=list(LEVELS)
    return evidence,path


def read(work,bank,k,modelsha,verify=False):
    key,path=prior(work,bank,k,modelsha,data(work,k))
    manifest=load(path.with_suffix('.json'))
    assert manifest['key']==key and path.stat().st_size==sum(manifest['lengths'])*2*DIM
    if verify:assert manifest['hash']==digest(path)
    buf=np.memmap(path,mode='r',dtype='<f2').reshape(-1,DIM)
    start=0
    for i,n in enumerate(manifest['lengths']):
        yield i,buf[start:start+n,:CONFIG['phones']],buf[start:start+n,CONFIG['phones']:]
        start+=n
    assert start==len(buf)


@torch.inference_mode()
def write(work,models,folder,bank,names):
    torch.set_num_threads(2)
    torch.cuda.set_per_process_memory_fraction(.23)
    net,sha=head(folder)
    tower=Acoustic(models,levels=LEVELS)
    started=time.perf_counter()
    total=0
    for k in names:
        if k not in DEV:raise ValueError(k)
        rows=data(work,k)
        key,path=prior(work,bank,k,sha,rows)
        out=path.with_suffix('.json')
        if out.is_file():
            assert sum(1 for _ in read(work,bank,k,sha,True))==len(rows)
            print('cached',k,len(rows),flush=True)
            continue
        path.parent.mkdir(exist_ok=True)
        temp=path.with_suffix('.partial')
        lengths=[]
        with temp.open('wb')as f:
            for row in rows:
                pcm=raw(work,row)
                x=tower(pcm)
                p,g=net(x.unsqueeze(0))
                values=torch.cat((p.log_softmax(-1),g.log_softmax(-1)),-1)[0].half().cpu().numpy()
                assert values.shape==(len(x),DIM)and np.isfinite(values).all()
                values.tofile(f)
                lengths.append(len(x))
                total+=1
                if total%1000==0:print(total,k,round(time.perf_counter()-started,2),flush=True)
        assert temp.stat().st_size==sum(lengths)*2*DIM
        temp.replace(path)
        save(out,dict(key=key,hash=digest(path),lengths=lengths))
        print('finished',k,len(rows),round(time.perf_counter()-started,2),flush=True)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Assertions required')
    w,models,name,bank=sys.argv[1:5]
    if not bank.isidentifier():raise ValueError('Invalid cache name')
    order=('freshroom19','freshlive19','freshweb19','archive','hall19','brisk19')
    write(Path(w),Path(models),Path(w)/name,bank,sys.argv[5:]or tuple(dict.fromkeys(order+tuple(DEV))))

