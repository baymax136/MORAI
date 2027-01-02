"""Select only on development data and bundle one head with the shared backbone."""
import sys,shutil,hashlib,json
from pathlib import Path
from safetensors.numpy import load_file
import numpy as np

def load(path):return json.loads(path.read_text('utf8'))
def sha(path):return hashlib.sha256(path.read_bytes()).hexdigest()
def put(path,obj):path.write_text(json.dumps(obj,ensure_ascii=False,indent=2)+'\n','utf8')

def freeze(w,root):
    stages=[load(w/(name+'.json')) for name in ['detect','aligned']]
    assert stages[0]['sha256']==stages[1]['parent']
    assert stages[0]['info']['dev']==stages[1]['info']['dev']
    best=max(stages[::-1],key=lambda t:t['trace'][t['selected']]['score'])
    deploy=root/'model'
    deploy.mkdir(exist_ok=True,parents=True)
    for file in (w/'candidate').iterdir():
        if file.is_file():shutil.copy2(file,deploy/file.name)
    for name in ('sixteenth','stream16','recovery16','plan16','backend16','cuda16','loss16',
                 'speechvote16','faithful16','document16','verify'):
        shutil.copyfile(Path(__file__).with_name(name+'.py'),deploy/(name+'.py'))
    cfg=load(deploy/'generator.json')
    path=w/(best['stage']+'.safetensors')
    assert sha(path)==best['sha256'] and best['base']==cfg['parent']
    shutil.copy2(path,root/'MORAI-Polish-1.6.safetensors')
    put(root/'training.json',dict(stages=stages,selected=best['stage'],epoch=best['selected'],sha256=sha(path)))
    name='recovery.npz'
    np.savez(deploy/name,**load_file(path))
    cfg['files'][name]=sha(deploy/name)
    cfg['sizes'][name]=(deploy/name).stat().st_size
    cfg['checkpoint']=sha(path)
    cfg['bytes']=sum(cfg['sizes'].values())
    assert cfg['bytes']<=249850996
    put(deploy/'generator.json',cfg)
    print(best['stage'],best['selected'],cfg['bytes'],cfg['checkpoint'])
if __name__=='__main__':freeze(*map(Path,sys.argv[1:]))
