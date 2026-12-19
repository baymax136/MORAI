"""Earlier views of the same acoustic tower for the weak syllable experiment."""
from pathlib import Path
import argparse,time
from field19 import data,raw,digest,save,load,fingerprint
from pathdata19 import TRAIN

EARLY=(5,8,11,14,17)


def folder(work,panel):
    return work/'wordbase'/(panel+'.fp16')


def proof(work,panel):
    source,tag=(work/panel,TRAIN[0])if panel=='extension'else(work,panel)
    rows=data(source,tag)
    base=load(source/'layers'/(tag+'.json'))
    h=fingerprint([row['sha256']for row in rows])
    assert base['source']==h and len(base['lengths'])==len(rows)
    original=digest(Path(__file__).with_name('encoder19.py'))
    assert original==base['encoder']
    return source,rows,dict(manifest=h,layers=list(EARLY),lengths=base['lengths'],encoder=original,
                            code=digest(Path(__file__)))


def check(work,panel,verify=True):
    _,rows,key=proof(work,panel)
    path=folder(work,panel)
    info=load(path.with_suffix('.json'))
    assert info['key']==key and path.stat().st_size==sum(key['lengths'])*10240
    if verify:
        assert digest(path)==info['hash']
    return rows,key['lengths'],path,info['hash']


def record(work,panel,tower,step=12):
    source,rows,key=proof(work,panel)
    path=folder(work,panel)
    path.parent.mkdir(exist_ok=True,parents=True)
    target=path.with_suffix('.json')
    if target.is_file():
        check(work,panel)
        print('cached',panel,flush=True)
        return
    start=time.monotonic()
    part=path.with_suffix('.pending')
    with part.open('wb')as f:
        for i in range(0,len(rows),step):
            waves=[raw(source,row)for row in rows[i:i+step]]
            result=tower.batch(waves)
            assert [len(x)for x in result]==key['lengths'][i:i+step]
            for x in result:
                values=x.cpu().numpy()
                assert values.dtype=='float16' and values.shape[1:]==(5,1024)
                f.write(values.tobytes())
            if i%960==0:
                print(panel,i,round(time.monotonic()-start,1),flush=True)
    assert part.stat().st_size==sum(key['lengths'])*10240
    part.replace(path)
    save(target,dict(hash=digest(path),key=key))
    print('ready',panel,len(rows),round(time.monotonic()-start,1),flush=True)


if __name__=='__main__':
    assert __debug__
    p=argparse.ArgumentParser()
    p.add_argument('work',type=Path)
    p.add_argument('models',type=Path)
    a=p.parse_args()
    from encoder19 import Acoustic,torch
    torch.set_num_threads(3)
    torch.cuda.set_per_process_memory_fraction(.32)
    tower=Acoustic(a.models,levels=EARLY)
    for name in TRAIN:
        record(a.work,name,tower)

