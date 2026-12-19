"""Audit the final low-rank update, renewed far-field data and controls.

Proof files retain aggregate sizes and hashes only. No waveform, transcript
or meeting identifier is published in a release archive.
"""
from pathlib import Path
import math
from field19 import data,load,digest,fingerprint
from record19 import load_run
from revblend19 import score
from roundproof19 import samples,verify_head,reserve
import arraysets19 as arrays
import adapter19

ROOT=Path(__file__).resolve().parent
FRESH={arrays.SINGLE:'0682fe495b2d5f54bc57700878d0a80a4081400da3b1269038773b10b8303544',
       arrays.MIXED:'9ee07e2102a0461e47c3bfb3f7d314c6753b5951ea0ca8f4e0f0d13344c4ab04'}
TEACHERS=('round4','round5','round7','round8')


def spoken(work,parent):
    base=verify_head(work,'mentorA')
    proof=samples(work,parent)
    folder=work/'spokeA'
    log=load(folder/'train.json')
    assert log['trainer']==digest(ROOT/'adapt19.py')
    assert log['adapter']==digest(ROOT/'adapter19.py')
    assert log['weights']==digest(folder/'update.safetensors')
    assert log['kind']=='spoken' and log['config']==adapter19.CONFIG
    assert sum(math.prod(v) for v in adapter19.shapes().values())==log['parameters']==9298
    assert log['sources']==[base['stages'][k]['weights']for k in ('blendrev','mentorA')]
    assert log['inputs']==load(work/'mentorA/train.json')['inputs']
    assert log['inputs']['round8']['cache']==proof['inputs']
    assert log['args']['epochs']==len(log['history'])
    assert log['args']['teacher']=='mentorA'
    for ep,item in enumerate(log['history'],1):
        metric=sum(q*score(item['panels'][k]) for k,q in zip(TEACHERS,(.09,.10,.29,.52),strict=True))
        assert item['epoch']==ep and abs(metric-item['objective'])<1e-10
    selected=min(log['history'],key=lambda v:v['objective'])
    assert selected['epoch']==log['selected']
    return dict(training=proof,stages=base['stages'],trainer=log['trainer'],adapter=log['adapter'],
                inputs=log['inputs'],weights=log['weights'],selected=log['selected'],
                name=folder.name,metrics=selected['panels'],log=digest(folder/'train.json'))


def arrays_proof(work,parent,controls=True):
    p=arrays.verify(work,parent)
    results={}
    for tag,reference in FRESH.items():
        panel=p['panels'][tag]
        assert panel['manifest']==reference
        if not controls:
            continue
        doc=load_run(work,tag,'whole')
        assert doc['source']==panel['audio'] and doc['script']==digest(ROOT/'record19.py')
        assert doc['resume']==digest(ROOT/'record_safe19.py')
        assert doc['retry']==digest(ROOT/'native19.py')
        heard=[row['heard']for row in doc['rows']]
        assert len(heard)==panel['n'] and all(len(x)==3 for x in heard)
        fields=dict(audio=panel['audio'],observations=fingerprint(heard),inputs=fingerprint([z[0]for z in heard]))
        values={}
        for label in ('1.8','4B'):
            run=load(work/'baseline'/(tag+'-'+label+'.json'))
            source='bounded19.py' if label=='4B' else 'baseline19.py'
            assert run['key']==dict(**fields,version=label,script=digest(ROOT/source))
            assert len(run['results'])==panel['n']
            assert run['outputs']==fingerprint([z['text']for z in run['results']])
            if label=='4B':
                assert run['model']==load(parent/'corpus18.json')['sayit']
                limited=[i for i,v in enumerate(run['results'])if v.get('capped')]
                assert run['capped']==limited
                assert all(run['results'][i]['text']==heard[i][0]for i in limited)
                values['capped']=len(limited)
            else:
                assert run['model']['checkpoint']==load(parent/'model/generator.json')['checkpoint']
            values[label]=run['outputs']
        results[tag]=dict(**fields,model=doc['model'],backend=doc['backend'],outputs=values)
    return dict(**p,paired=results,sourceScript=digest(ROOT/'microphones19.py'))


def extra(work,parent,controls=True):
    update=spoken(work,parent)
    oral=reserve(work,parent,controls)
    audio=arrays_proof(work,parent,controls)
    if controls:
        runs=[oral,*audio['paired'].values()]
        for kind in ('model','backend'):
            assert all(r[kind]==runs[0][kind] for r in runs)
    print('update',update['name'],update['selected'],'oral',oral['info']['total'],
          'array',sum(v['n'] for v in audio['panels'].values()),'verified',flush=True)
    return update,oral,audio
