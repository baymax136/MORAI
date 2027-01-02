"""Re-use only the already isolated training waveforms for acoustic alignment.

The early reader and the original ASR are frozen. No output from another
engine, user audio, or held-out utterance enters the trainable features.
"""
from pathlib import Path
import argparse,time
import torch,numpy as np
from safetensors.torch import load_file
from field19 import data,h,digest,save,load,fingerprint
from pathdata19 import TRAIN,material
from phonefit19 import source
from phoneread19 import Early,LEVELS,CONFIG
from earlyvoice19 import check


@torch.inference_mode()
def write(work,parent,root,folder,out):
    torch.set_num_threads(3)
    torch.cuda.set_per_process_memory_fraction(.18)
    cfg=load(root/'train.json')
    path=root/'early.safetensors'
    assert cfg['weights']==digest(path)and cfg['config']==CONFIG
    net=Early(**CONFIG)
    net.load_state_dict(load_file(str(path)))
    net=net.eval().cuda()
    q,a,splits,info=source(folder)
    assert cfg['source']['files']==info['files']
    proof=info['proof']
    selected={(z[0],z[1],z[2]):group for group,rows in splits.items() for z in rows}
    held={h(v['expected'])for v in data(work,'sessions19')}
    manifests={};tags=set();offset=0;table=[]
    for panel in TRAIN:
        _,rows,_,roles,stamp=material(work,parent,panel)
        assert stamp==proof['training'][panel]
        seq,lens,_,hash0=check(work,panel,False)
        assert seq==rows and hash0==proof['features'][panel]['hash']
        entries=[]
        for j,(v,n,role) in enumerate(zip(rows,lens,roles,strict=True)):
            if (panel,offset,n)in selected:
                assert selected[panel,offset,n]==role
                if role=='train':tags.add(h(v['expected']))
                entries.append([j,offset,n,role])
                table.append((offset,n))
            offset+=n
        manifests[panel]=entries
    assert offset==len(q)==proof['total']and len(table)==len(selected)and not held&tags
    assert not out.exists()
    out.mkdir()
    start=time.monotonic()
    width=CONFIG['phones']+CONFIG['characters']
    dst=out/'early.f16'
    frames=np.memmap(dst,dtype='<f2',mode='w+',shape=(offset,width))
    table.sort(key=lambda z:z[1])
    n=48
    for pos in range(0,len(table),n):
        entries=table[pos:pos+n]
        f=max(z[1]for z in entries)
        length=torch.tensor([u[1]for u in entries])
        mask=torch.arange(f)[None,:]<length[:,None]
        locations=(torch.tensor([u[0]for u in entries])[:,None]+torch.arange(f)).masked_fill_(~mask,0).flatten()
        x=q.index_select(0,locations).cuda(non_blocking=True).view(-1,len(LEVELS),1024)
        x=(x*a.index_select(0,locations).cuda(non_blocking=True)).float().view(len(entries),f,len(LEVELS),1024)
        p,g=net(x,mask.cuda())
        result=torch.cat((p.log_softmax(-1),g.log_softmax(-1)),2).half().cpu().numpy()
        assert np.isfinite(result).all()
        for m,(lo,count)in enumerate(entries):
            frames[lo:lo+count]=result[m,:count]
        if pos%(n*100)==0:print('frames',pos,len(table),round(time.monotonic()-start,2),flush=True)
    frames.flush()
    del frames
    assert dst.stat().st_size==offset*width*2
    meta=dict(posteriors=digest(dst),model=cfg['weights'],size=[offset,width],registry=manifests,
              features=digest(folder/'index.json'),folds=proof['folds'],code=digest(Path(__file__)),
              newCollection=fingerprint(sorted(held)),intersections=len(held&tags),trainRegistry=fingerprint(sorted(tags)),
              device=torch.cuda.get_device_name(),torch=str(torch.__version__))
    save(out/'data.json',meta)
    print('done',len(table),round(time.monotonic()-start,2),meta['posteriors'],flush=True)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Assertions required')
    p=argparse.ArgumentParser()
    for k in ('work','parent','root','folder','out'):p.add_argument(k,type=Path)
    write(**vars(p.parse_args()))
