"""Freeze selected candidate before calling any comparisons with the test labels."""
from pathlib import Path
import sys,shutil,json
from export15 import read,write,sha
def freeze(w,old,root):
    stages={k:read(w/(k+'-dev.json')) for k in ['open','real']}
    traces={k:read(w/(k+'.json')) for k in stages}
    for k in stages:assert stages[k]['sha256']==traces[k]['sha256']
    assert traces['real']['parent']==traces['open']['sha256']
    choice=max(stages,key=lambda z:(stages[z]['score'],z=='real'))
    pick=w/('candidate' if choice=='open' else 'adapted')
    assert read(pick/'generator.json')['checkpoint']==stages[choice]['sha256']
    target=root/'model'
    shutil.copytree(pick,target)
    for name in ['semantic15.py','fifteenth.py','document15.py','verify.py','README.md','NOTICE.txt']:
        source=Path(__file__).with_name(name)
        if source.is_file():shutil.copyfile(source,target/name)
    dst=root/'MORAI-Polish-1.5.safetensors'
    shutil.copyfile(w/(choice+'.safetensors'),dst)
    assert sha(dst)==traces[choice]['sha256']
    meta=dict(version='1.5',sha256=sha(dst),selected=choice,stages=traces,selection=stages,previous=sha(old/'model/generator.json'),
              criterion='gain - 4 * damage - wrong changes; ties prefer real adaptation')
    write(root/'training.json',meta)
    print(choice,sha(dst),flush=True)
if __name__=='__main__':freeze(*map(Path,sys.argv[1:]))
