"""Re-test prior material with the locked build. Never pool it with the holdout."""
from collections import Counter
from pathlib import Path
import argparse
from field19 import load,digest,fingerprint
from trialgate19 import guard,once,parser
from score19 import matrix,tabulate,paired_data
from heldscore19 import strict,join_strict
from losscheck19 import stats,merge
from compare_written19 import outputs,tables
from followtest19 import OLD,THIRD

DEV="""archive freshroom19 freshweb19 freshlive19 turnreserve19 arrayreserve19 hesitate19 meeting19 net19 read19 switch19 hall19 overlap19 brisk19 pause19 roomcheck19 webcheck19 readcheck19 mixcheck19 headdev arraydev head19 array19 voicedev voicetest restart19 hesitatedev intent19 nearbydev nearby19 interdev inter19 crowdreserve19""".split()
TTS=('voicedev','voicetest')


def speech(a,lock,proof):
    sections={}
    inputs={}
    for tag in DEV:
        rows,meta=paired_data(a.work,a.version,tag)
        assert meta['files']==lock['files'] and meta['model']==lock['model']
        assert meta['script']==lock['evaluators']['bench19.py']
        for k in ('1.8','4B'):
            doc=load(a.work/'baseline'/(tag+'-'+k+'.json'))
            if k=='4B':
                assert doc['model']==proof['inputs']['worker']
                limited=[i for i,z in enumerate(doc['results']) if z.get('capped')]
                assert all(rows[i]['output']['4B']==rows[i]['input'] for i in limited)
            else:assert doc['model']['checkpoint']==proof['inputs']['previous']
        vec,flags=matrix(rows)
        inputs[tag]=meta
        sections[tag]=dict(vector=vec,flags=flags,strict=strict(rows),surface=stats(rows),capped=len(limited))
    def pack(name,keys):
        items=[sections[k] for k in keys]
        vec=[z for v in items for z in v['vector']]
        audit=Counter()
        for v in items:audit.update(v['flags'])
        out=tabulate(name,vec,audit,name=='archive')
        return dict(**out,strict=join_strict([v['strict']for v in items]),
                  surface=merge(v['surface']for v in items),capped=sum(v['capped']for v in items))
    panels={name:pack(name,[name])for name in DEV}
    panels['synthetic']=pack('synthetic',TTS)
    panels['recorded']=pack('recorded',[k for k in DEV if k not in TTS])
    panels['all']=pack('all',DEV)
    assert panels['all']['metrics']['auto']['n']==27434
    return dict(panels=panels,inputs=inputs,identities=fingerprint(inputs),synthetic=TTS,
        developmentOnly=True,recordingsMayOverlap=True)


def written(a,lock,proof):
    rows=[]
    inventory={}
    for panel in OLD if a.mode=='old-text'else THIRD:
        group,p=outputs(a,panel)
        info=p['1.9']['info']
        assert info['checkpoint']==lock['model'] and info['scripts']==lock['files']
        assert p['1.8']['info']['checkpoint']==proof['inputs']['previous']
        assert p['4B']['info']==proof['inputs']['worker']
        if a.mode=='text':
            spec=lock['corpora']['authored']
            assert p['content']==spec['content']and p['inputs']==spec['inputs']
            for label in ('1.8','4B'):assert p[label]['outputs']==proof['inputs']['written'][label]
        inventory[panel]=p
        rows.extend(group)
    metrics=tables(rows)
    return dict(panels=inventory,metrics=metrics,n=len(rows),developmentOnly=a.mode=='old-text')


def run(a):
    lock,proof=guard(a)
    value=written(a,lock,proof)if a.mode in ('text','old-text')else speech(a,lock,proof)
    once(a.output,dict(lock=digest(a.lock),method=digest(Path(__file__)),mode=a.mode,**value))


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Assertions required')
    p=argparse.ArgumentParser()
    parser(p)
    p.add_argument('parent',type=Path)
    p.add_argument('mode',choices=('speech','text','old-text'))
    run(p.parse_args())
