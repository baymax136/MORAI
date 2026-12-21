"""Five-way written evaluation across all trials. Keep authored tasks separate."""
import argparse
from contextlib import nullcontext
from pathlib import Path
import sys

HERE=Path(__file__).resolve().parent
sys.path.append(str(HERE))
from freeze import VERSION, D, checked
import text_protocol
import written_pair
from written_check import TASKS
from field19 import load,digest
from compare_written19 import outputs,tables
from trialgate19 import once


def gather(args):
    w=args.work
    book=checked(w,args.model)
    old=load(w/'shipLock19.json')
    middle=load(w/'review-lock.json')
    identity=load(w/'proof1293.json')['inputs']
    locked=load(w/'qa19/written/fieldtext19.lock.json')
    assert text_protocol.inventory(w,args.parent)==locked
    assert written_pair.inventory(w,args.parent)==load(w/'written/safetytest19.lock.json')
    reports={}
    for task in (text_protocol.NAME, written_pair.NAME, *TASKS):
        is_new=task==text_protocol.NAME
        root=w/'qa19' if is_new else w
        panels={}
        versions=[(D['base'],middle),(VERSION,book)]
        if not is_new:versions.insert(0,('stable19',old))
        for version,spec in versions:
            run=argparse.Namespace(parent=args.parent,work=root,version=version)
            manager=(text_protocol.panel() if is_new else
                     written_pair.panel() if task==written_pair.NAME else nullcontext())
            with manager:rows,proof=outputs(run,task)
            assert proof['1.9']['info']['scripts']==spec['files']
            assert proof['1.9']['info']['checkpoint']==spec['model']
            if is_new:
                assert proof['content']==book['written'] and proof['inputs']==locked['inputs']
            elif task==written_pair.NAME:
                assert proof['content']==middle['written']
            elif task=='finaltext19':
                assert proof['content']==old['corpora']['authored']['content']
            assert proof['4B']['info']==identity['worker'] and proof['1.8']['info']['checkpoint']==identity['previous']
            for key in ('1.8','4B','1.9'):
                mode=version if key=='1.9' else 'previous'
                path=root/'written'/mode/(task+'-'+key+'.json')
                assert len(load(path)['results'])==len(rows)
            print('checked',version,task,len(rows),flush=True)
            panels[version]=dict(proof=proof,metrics=tables(rows))
        for field in ('content','inputs','1.8','4B'):
            assert all(report['proof'][field]==panels[VERSION]['proof'][field] for report in panels.values())
        reports[task]=dict(heldOut=is_new,runs=panels)
    return dict(script=digest(Path(__file__)),lock=digest(w/'quality-lock.json'),panels=reports)


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    for field in ('work','parent','model','out'):
        p.add_argument(field,type=Path)
    a=p.parse_args()
    once(a.out,gather(a))
