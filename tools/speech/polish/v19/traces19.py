"""Frozen activity and CTC observations for omission training. TRAIN splits only."""
from pathlib import Path
import argparse,hashlib
import numpy as np
from field19 import save,load,digest,fingerprint
from frames19 import read_frames
from primary19 import PANELS


def feature_key(work,tag,reader,activity):
    a=load(work/'layers'/(tag+'.json'))
    files=[work/reader/'reader.safetensors',work/activity/'speaker.safetensors']
    for f in files:
        assert digest(f)==load(f.parent/'train.json')['weights']
    return dict(tag=tag,activations=a['hash'],levels=a['levels'],source=a['source'],
                params=[digest(f) for f in files],code=[digest(Path(__file__).with_name(f+'.py'))
                   for f in ('ctc19','speaker19','traces19')])


def predict(work,tag,reader,activity,batch=24):
    import torch,time
    from ctc19 import Reader
    from speaker19 import Concurrency
    from safetensors.torch import load_file
    from weights19 import SPEAKER,TAPS,READER
    assert tag in PANELS
    root=work/'likelihood'
    root.mkdir(exist_ok=True)
    file=root/(tag+'.fp16')
    desc=root/(tag+'.json')
    key=feature_key(work,tag,reader,activity)
    if desc.is_file() and file.is_file():
        info=load(desc)
        if key==info['key'] and digest(file)==info['hash']:
            print('cached',tag,flush=True)
            return
    net=Reader(**READER).cuda().eval()
    second=Concurrency(**SPEAKER).cuda().eval()
    net.load_state_dict(load_file(str(work/reader/'reader.safetensors')))
    second.load_state_dict(load_file(str(work/activity/'speaker.safetensors')))
    levels,pairs=read_frames(work,tag)
    assert tuple(levels)==TAPS
    lengths=[len(x) for z,x in pairs]
    t=time.monotonic()
    with file.open('wb') as dst,torch.inference_mode():
        for i in range(0,len(pairs),batch):
            block=pairs[i:i+batch]
            sizes=torch.tensor([len(v) for z,v in block],device='cuda')
            x=torch.nn.utils.rnn.pad_sequence([torch.tensor(v) for z,v in block],batch_first=True).cuda()
            mask=torch.arange(x.shape[1],device=x.device)[None,:]<sizes[:,None]
            obs=torch.cat((net(x).log_softmax(-1),second(x,mask).sigmoid()),-1)
            values=obs[mask].half().cpu().numpy()
            assert values.shape[1]==415 and np.isfinite(values).all()
            dst.write(values.tobytes())
            if not i%(batch*60):
                print(tag,i,round(time.monotonic()-t,2),flush=True)
    assert file.stat().st_size==sum(lengths)*415*2
    save(desc,dict(key=key,lengths=lengths,hash=digest(file)))
    print(tag,len(pairs),sum(lengths),round(time.monotonic()-t,2),flush=True)


def read(work,name,reader,activity):
    root=work/'likelihood'
    desc=load(root/(name+'.json'))
    f=root/(name+'.fp16')
    assert desc['key']==feature_key(work,name,reader,activity) and desc['hash']==digest(f)
    lengths=desc['lengths']
    a=np.memmap(f,dtype='<f2',mode='r',shape=(sum(lengths),415))
    offset=0
    for n in lengths:
        curr=a[offset:offset+n].astype(np.float32)
        offset+=n
        yield curr[:,:412],curr[:,412:]


if __name__=='__main__':
    assert __debug__
    import torch
    torch.set_num_threads(3)
    p=argparse.ArgumentParser()
    p.add_argument('work',type=Path)
    p.add_argument('reader')
    p.add_argument('activity')
    p.add_argument('panels',choices=PANELS,nargs='+')
    args=p.parse_args()
    for tag in args.panels:
        predict(args.work,tag,args.reader,args.activity)
