"""Reference-only screening of the new natural self-correction panel.

Read official transcripts and original audio before seeing outputs.
Each original clip counts once. Controls are compared with each engine's
actual pre-edit input. Strict resolution tests retain required facts and
remove retired wording. They are a diagnostic, not a general semantic score.
"""
from pathlib import Path
from collections import Counter
import argparse,re
from field19 import data,load,save,digest,letters,fingerprint,h
from realintent19 import outcome
from turnreserve19 import NAME
from crowdreport19 import protected
from earcheck19 import write

HERE=Path(__file__).with_suffix('.json')
SYSTEMS=('Qwen','1.8','auto','1.8-preview','1.9-preview','4B')


def check(args):
    audit=load(args.audit)
    lock=load(args.lock)
    assert digest(args.lock)==audit['final']
    assert digest(Path(__file__))==audit['additionalEvaluators']['turntruth19']
    for name in ('realintent19','score19','voice19'):
        assert lock['policy']['evaluators'][name]==digest(HERE.with_name(name+'.py'))
    clips=data(args.work,NAME)
    assert fingerprint(clips)==audit['oral']['info']['manifest']
    assert len(clips)==884
    return audit,lock['policy'],clips


def screen(args):
    audit,policy,clips=check(args)
    notes=load(args.work/'turnnotes.json')
    assert set(notes)=={str(i)for i in range(len(clips))}
    cases=[]
    for i,z in enumerate(clips):
        entry=notes[str(i)]
        record=dict(id=i,ref=h(z['expected']),pcm=z['sha256'])
        if isinstance(entry,str):
            assert entry in ('hold','ambiguous')
            record['group']=entry
        else:
            required,obsolete=entry
            assert required and obsolete and all(isinstance(row,list)for row in entry)
            assert all(isinstance(x,str) and 0<len(x)<=96 and not re.search(x,'')
                       for x in required+obsolete)
            record.update(group='repair',required=required,obsolete=obsolete)
            assert outcome(z['expected'],record)==(True,True),(i,entry)
        cases.append(record)
    print(Counter(z['group'] for z in cases))
    write(args.work/'turnlabels.json',dict(audit=digest(args.audit),source=fingerprint(notes),
          assistantOnly=True,cases=cases))


def score(args):
    audit,policy,clips=check(args)
    labels=load(HERE)
    assert labels['audit']==digest(args.audit)
    rows,proof=protected(args,policy,audit,NAME)
    previews={}
    for tag,ver,key in [('1.8-preview','prior','1.8'),('1.9-preview',args.version,'auto')]:
        doc=load(args.work/'oral'/ver/(NAME+'.json'))
        outputs=doc.pop('items')
        assert fingerprint(outputs)==doc['outputs']
        assert doc['script']==policy['evaluators']['voice19']
        assert doc['source']==proof['predictions'][key]
        assert doc['audio']==proof['audio'] and doc['prompt']==proof['inputs']
        if tag=='1.8-preview':
            assert doc['outputs']==audit['oral']['controls'][tag]
        else:
            assert doc['checkpoint']==policy['model'] and doc['model']==policy['files']
        for z,x in zip(rows,outputs,strict=True):
            z['output'][tag]=x
        previews[tag]=doc
    table={k:Counter() for k in SYSTEMS}
    counts=Counter()
    cases=[]
    for i,(ref,rec,row) in enumerate(zip(clips,labels['cases'],rows,strict=True)):
        assert rec['pcm']==ref['sha256'] and rec['ref']==h(row['expected']) and rec['id']==i
        group=rec['group']
        counts[group]+=1
        checkup={}
        for name,t in table.items():
            out=row['output'][name]
            before=row['output'][{'1.8-preview':'1.8','1.9-preview':'auto'}.get(name,'Qwen')]
            same=letters(out)==letters(row['input'])
            intact=letters(out)==letters(before)
            t.update(n=1,changedInput=int(not same),changedStage=int(not intact))
            case=dict(unchanged=same,sameStage=intact)
            if group=='repair':
                assert outcome(ref['expected'],rec)==(True,True)
                target,old=outcome(out,rec)
                known,previous=outcome(row['input'],rec)
                matched=target and not old
                t.update(repairs=1,resolved=int(matched),bothAtInput=int(known and previous),
                         fromBoth=int(known and previous and matched),required=int(target),
                         lostRequired=int(known and not target),keptBoth=int(target and old),
                         afterEdit=int(matched and not same),editedUnresolved=int(not matched and not same))
                case.update(required=target,obsolete=old,resolved=matched)
            else:
                t[group]+=1
                t[group+'Unchanged']+=int(same)
                t[group+'StageIntact']+=int(intact)
            checkup[name]=case
        cases.append(dict(id=i,group=group,systems=checkup))
    write(args.output,dict(labels=digest(HERE),source=proof,previews=previews,
        counts=counts,systems=table,cases=cases,method=digest(Path(__file__)),assistantOnly=True))
    print(dict(counts))
    for key,v in table.items():
        print(key,dict(v))


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('Assertions required')
    p=argparse.ArgumentParser()
    for k in ('work','lock','audit'):
        p.add_argument(k,type=Path)
    p.add_argument('action',choices=['screen','score','references'])
    p.add_argument('--start',type=int,default=0)
    p.add_argument('--end',type=int,default=40)
    p.add_argument('--version',default='release')
    p.add_argument('--output',type=Path)
    a=p.parse_args()
    if a.action=='screen':
        screen(a)
    elif a.action=='references':
        _,_,clips=check(a)
        for j in range(a.start,a.end):
            print(j,clips[j]['expected'])
    else:
        score(a)
