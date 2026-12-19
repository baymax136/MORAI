"""Read-only checks shared by the last post-freeze listening and scoring passes."""
from pathlib import Path
from field19 import load,digest,fingerprint,data,save
from finalspeech19 import FINAL
from freshintent19 import NAME
from record19 import load_run
from score19 import paired_data

ROOMS=tuple(FINAL)
PANELS=(*ROOMS,NAME)
DEFAULT='ship'
ROOT=Path(__file__).resolve().parent


def once(path,doc):
    if not path.exists():save(path,doc)
    assert load(path)==doc,path


def guard(a):
    lock=load(a.lock)
    assert lock['version']=='1.9' and lock['bytes']==244927404
    assert digest(a.proof)==lock['evidence']
    assert lock['policy']==digest(ROOT/'protocol19.json')
    assert all(digest(ROOT/k)==v for k,v in lock['evaluators'].items())
    assert all(digest(ROOT/k)==v for k,v in lock['implementation'].items())
    proof=load(a.proof)
    assert proof['corpora']==lock['corpora']
    assert tuple(proof['inputs']['audio'])==PANELS
    return lock,proof


def source(work,name,lock):
    assert name in PANELS
    records=data(work,name)
    bound=lock['corpora']['audio'][name]
    assert len(records)==bound['n'] and fingerprint(records)==bound['manifest']
    assert fingerprint([r['sha256']for r in records])==bound['audio']
    return records


def first(work,name,lock,proof):
    records=source(work,name,lock)
    packet=load_run(work,name,'whole')
    turns=[t['heard']for t in packet['rows']]
    spec=proof['inputs']['audio'][name]
    assert len(turns)==len(records)
    assert spec['audio']==packet['source']==lock['corpora']['audio'][name]['audio']
    assert spec['observations']==fingerprint(turns)
    assert spec['inputs']==fingerprint([s[0]for s in turns])
    return records,turns


def paired(a,name,lock,proof):
    rows,info=paired_data(a.work,a.version,name)
    assert info['model']==lock['model'] and info['files']==lock['files']
    assert info['script']==lock['evaluators']['bench19.py']
    audit=proof['inputs']['audio'][name]
    labels=lock['corpora']['audio'][name]
    assert len(rows)==labels['n'] and info['labels']==labels['labels']
    for k in ('audio','inputs','observations'):assert info[k]==audit[k]
    for m in ('1.8','4B'):
        path=a.work/'baseline'/(name+'-'+m+'.json')
        assert info['predictions'][m]==audit['results'][m]['outputs']
        assert digest(path)==audit['results'][m]['file']
    for item in rows:
        for obj in (item['audit'],item['plain']):
            assert not any(value for key,value in obj.items()if
                       'fallback'in key.lower()or key in ('incompleteCheck','staleAudio','mismatch'))
    return rows,info


def revisions(a,k,info,lock):
    """1.8 explicit, 1.9 explicit and readable outputs are never mixed."""
    values={}
    records={}
    for label,folder,field,model in [('1.8-explicit','prior','1.8','voice19.py'),
                      ('explicit',a.version,'auto','voice19.py'),('readable',a.version+'-readable','auto','styles19.py')]:
        packet=load(a.work/'oral'/folder/(k+'.json'))
        outputs=packet.pop('items')
        assert len(outputs)==info['n'] and packet['outputs']==fingerprint(outputs)
        assert packet['script']==lock['evaluators'][model]
        assert packet['source']==info['predictions'][field]
        assert packet['audio']==info['audio'] and packet['prompt']==info['inputs']
        if field=='auto':
            assert packet['checkpoint']==lock['model']and packet['model']==lock['files']
        else:
            assert packet['checkpoint']==load(a.proof)['inputs']['previous']
        values[label]=outputs
        records[label]=packet
    return values,records


def parser(target):
    for k in ('work','lock','proof'):target.add_argument(k,type=Path)
    target.add_argument('--version',default=DEFAULT)
    target.add_argument('--output',type=Path)
