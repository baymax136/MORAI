"""Verify exact train/validation separation from every later blind reserve."""
from pathlib import Path
import sys

HERE=Path(__file__).resolve().parent
sys.path.extend(str(HERE.parent/k)for k in ('quality19','review19'))
sys.path.append(str(HERE))
from field19 import digest,data,fingerprint,h,load
from trialgate19 import once
from record19 import load_run
import written_pair,text_protocol,unseen,written19

PANELS=('sessions19','followvoice19','followshort19','followturn19','everyday19',
        'newspeech19','decisions19','fieldtalk19','newsample19','switchback19')


def check(w,root):
    hashes=load(root/'registry.json')
    doc=load(root/'manifest.json')
    assert digest(root/'registry.json')==doc['registry']
    assert digest(root/'examples.json')==doc['sha']==load(root/'isolation.json')['training']
    exposed={}
    for name in PANELS:
        exposed[name]={h(r['expected'])for r in data(w,name)}
        if name!='sessions19':
            exposed[name+'-draft']={h(x) for z in load_run(w,name,'whole')['rows'] for x in z['heard']}
    for package in (written_pair,text_protocol,unseen):
        with package.panel():
            rows=written19.authored(package.NAME)
            exposed[package.NAME]={h(row[k]) for row in rows for k in ('input','expected')}
    groups={k:set(values)for k,values in hashes.items()}
    assert not groups['valid']&groups['train']
    report={part:{k:len(v&src) for k,v in exposed.items()} for part,src in groups.items()}
    print('intersections',report,flush=True)
    assert sum(sum(v.values())for v in report.values())==0
    return dict(source=doc['sha'],registry=doc['registry'],method=digest(Path(__file__)),
                panels={k:fingerprint(sorted(v))for k,v in exposed.items()},overlap=report)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Assertions required')
    w,base=map(Path,sys.argv[1:3])
    once(base/'additional.json',check(w,base))
