"""Run the optional sentence cleanup on the same committed automatic output."""
import argparse
from pathlib import Path
import sys

sys.path.append(str(Path(__file__).resolve().parent))
from seal_release import checked, VERSION, D, NAMES
from bench19 import start,runtime
from trialgate19 import once
from score19 import paired_data
from field19 import digest, load
from styles19 import fresh
import gate


def run(a):
    import torch
    current=checked(a.work,a.sealed)
    old=load(a.work/'review-lock.json')
    expected=current if a.version==VERSION else load(a.work/'quality-lock.json')
    previous=load(a.work/'quality-lock.json')
    original=load(a.work/'shipLock19.json')
    assert runtime(a.model)==expected['files']
    torch.cuda.set_per_process_memory_fraction(.155)
    editor,_=start(a.model)
    assert editor.config['checkpoint']==expected['model']
    for name in a.names:
        rows,info=paired_data(a.work,a.version,name)
        if name!='finaloral19':
            source=current if name in NAMES else previous if name in previous['audio'] else old
            for key in ('inputs','observations','audio','labels','n'):
                assert info[key]==source['audio'][name][key]
        assert info['script']==original['evaluators']['bench19.py']
        assert info['files']==expected['files'] and info['model']==expected['model']
        packet,_=fresh(editor,a,rows,info)
        target=a.work/'oral'/(a.version+'-readable')/(name+'.json')
        once(target,packet)
        print(a.version,name,len(rows),digest(target),flush=True)
    assert runtime(a.model)==expected['files']


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    for key in ('work','sealed','model'):
        p.add_argument(key,type=Path)
    p.add_argument('version',choices=[VERSION,D['base']])
    p.add_argument('names',nargs='+',choices=[*NAMES,*gate.NAMES,'decisions19','finaloral19'])
    run(p.parse_args())
