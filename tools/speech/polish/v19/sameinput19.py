"""Paired supplementary control on the fresh, single-speaker panels.

Replay only material whose verified text differs. Pair every other
utterance by reusing the identical stock run. Neither ASR input nor
control ever receives a reference or gap position.
"""
from pathlib import Path
import argparse
from field19 import digest,load,save,fingerprint
from additional19 import PANELS
from arraysets19 import SINGLE
from baseline19 import say
from score19 import paired_data,matrix,aggregate,bootstrap


def run(a):
    verify=load(a.audit)
    assert digest(a.lock)==verify['final'] and verify['additionalEvaluators']['sameinput19']==digest(Path(__file__))
    policy=load(a.lock)['policy']
    control=load(a.parent/'corpus18.json')['sayit']
    groups={}
    pending=[]
    proof={}
    for k in (*PANELS,SINGLE):
        rows,verify_run=paired_data(a.work,a.version,k)
        assert verify_run['model']==policy['model'] and verify_run['files']==policy['files']
        assert verify_run['script']==policy['evaluators']['bench19']
        info=verify['rooms'if k==SINGLE else 'reserve']['paired'][k]
        assert info['inputs']==verify_run['inputs'] and info['observations']==verify_run['observations']
        assert info['audio']==verify_run['audio'] and info['outputs']['4B']==verify_run['predictions']['4B']
        assert load(a.work/'baseline'/(k+'-4B.json'))['model']==control
        groups[k]=rows
        for row in rows:
            assert not row['audit'].get('incompleteCheck')
            v=row['output']
            if row['input']==v['auto']:
                v['verified4B']=v['4B']
            else:
                pending.append([k,row['id'],v['auto']])
        proof[k]=dict(verified=verify_run['predictions']['auto'],raw=verify_run['inputs'],
                      control=verify_run['predictions']['4B'],n=len(rows))
    cache=a.work/'matched'/a.version/'second.json'
    if cache.is_file():
        ref=load(cache)
        assert ref['source']==fingerprint(pending) and ref['control']==control
        values=ref['values']
        assert ref['outputs']==fingerprint(values)
    else:
        values=[]
        if pending:
            batch,meta=say(a,[s for _,_,s in pending])
            assert meta==control
            values=[z['text']for z in batch]
        save(cache,dict(control=control,source=fingerprint(pending),outputs=fingerprint(values),values=values))
    for (name,j,x),y in zip(pending,values,strict=True):
        row=groups[name][j]
        assert row['id']==j and row['output']['auto']==x
        row['output']['verified4B']=y
    vec={}
    labels=['Qwen','4B','auto','verified4B']
    for k,rows in groups.items():
        proof[k]['matched']=fingerprint([z['output']['verified4B']for z in rows])
        for item in rows:
            item['output']={k:item['output'][k]for k in labels}
        vec[k]=matrix(rows)[0]
    vec['independent']=[v for k in PANELS for v in vec[k]]
    report={}
    for tag,cases in vec.items():
        report[tag]=dict(metrics=aggregate(cases),paired=bootstrap(cases,'auto','verified4B'))
        print(tag,[(k,z['cer'],z['hanRestored'],z['damage'])for k,z in report[tag]['metrics'].items()])
    out=dict(audit=digest(a.audit),protocol=digest(Path(__file__)),panels=report,control=control,
             records=proof,changed=len(pending),inputs=fingerprint(pending),outputs=fingerprint(values))
    if a.output.exists():
        assert load(a.output)==out
    else:
        save(a.output,out)


if __name__=='__main__':
    assert __debug__
    p=argparse.ArgumentParser()
    for k in ('work','parent','root','sayit','lock','audit','output'):
        p.add_argument(k,type=Path)
    p.add_argument('--version',default='release')
    run(p.parse_args())
