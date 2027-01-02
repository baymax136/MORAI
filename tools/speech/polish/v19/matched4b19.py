"""Additional control. Give the released 4B worker all verified 1.9 acoustic repairs.

Primary comparison uses identical raw Qwen hypotheses. Here the alternate
arm is allowed to consume the *same* verified draft, including spellings.
Never send a reference or a recording to the control worker.
"""
import argparse
from pathlib import Path
from field19 import save,load,fingerprint,digest
from score19 import paired_data,NEW,RESERVE,matrix,aggregate,bootstrap
from baseline19 import say


def measure(args):
    groups=dict(archive=['archive'],development=NEW+['pause19'],confirmation=RESERVE,
                pairedEval=['headdev','arraydev'],pairedTest=['head19','array19'])
    panels={}
    changed=[]
    proof={}
    info=load(args.parent/'corpus18.json')['sayit']
    for name in sum(groups.values(),[]):
        rows,rec=paired_data(args.work,args.version,name)
        assert load(args.work/'baseline'/(name+'-4B.json'))['model']==info
        panels[name]=rows
        pending=[]
        for row in rows:
            assert not row['audit'].get('incompleteCheck')
            output=row['output']
            if row['input']==output['auto']:
                output['verified4B']=output['4B']
            else:
                pending.append(row['id'])
                changed.append((name,row['id'],output['auto']))
        proof[name]=dict(verified=rec['predictions']['auto'],raw=rec['predictions']['Qwen'],
                         raw4B=rec['predictions']['4B'],new=len(pending),n=len(rows))
    path=args.work/'matched'/args.version/'replay.json'
    inputs=fingerprint(changed)
    if path.is_file():
        stored=load(path)
        assert stored['inputs']==inputs and stored['model']==info
        outputs=stored['outputs']
        assert stored['hash']==fingerprint(outputs)
    else:
        records,ident=say(args,[z for _,_,z in changed])
        assert ident==info
        outputs=[d['text'] for d in records]
        save(path,dict(inputs=inputs,model=ident,hash=fingerprint(outputs),outputs=outputs))
    for (name,i,src),value in zip(changed,outputs,strict=True):
        row=panels[name][i]
        assert row['output']['auto']==src and row['id']==i
        row['output']['verified4B']=value
    vectors={}
    for k,rows in panels.items():
        proof[k]['verified4B']=fingerprint([v['output']['verified4B'] for v in rows])
        for row in rows:
            row['output']={key:row['output'][key] for key in ('Qwen','auto','4B','verified4B')}
        vectors[k]=matrix(rows)[0]
    metrics={}
    for key,group in dict(groups,allShort=groups['archive']+groups['development']+RESERVE).items():
        records=sum([vectors[k] for k in group],[])
        stats=aggregate(records)
        # Repeated microphones are concurrent takes of the same utterances.
        # Do not count them as independent observations for an interval.
        ci={} if key.startswith('paired') else bootstrap(records,'auto','verified4B')
        metrics[key]=dict(metrics=stats,paired=ci)
        print(key,[(k,v['cer'],v['damage'],v['hanRestored'])for k,v in stats.items()])
    save(args.output,dict(panels=metrics,records=proof,model=info,changed=len(changed),
                          inputs=inputs,outputs=fingerprint(outputs),scoring=digest(Path(__file__))))


if __name__=='__main__':
    assert __debug__
    cli=argparse.ArgumentParser()
    for key in ('work','parent','root','sayit'):
        cli.add_argument(key,type=Path)
    cli.add_argument('version')
    cli.add_argument('--output',type=Path,required=True)
    measure(cli.parse_args())

