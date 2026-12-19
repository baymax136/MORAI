"""Supplementary checks for conversational training and real repair replays.

The initial audit is immutable. Independently assert all new training,
validation and evaluation manifests against it using both sentences and
targets. No inference outputs inform a training label.
"""
from pathlib import Path
import sys
from field19 import load,save,h,digest,fingerprint,data
from written19 import tests
from record19 import load_run
from conversetrain19 import withheld
from turnreserve19 import verify,NAME
from spans19 import result
from revblend19 import ROUNDS,score

ROOT=Path(__file__).resolve().parent
MANIFEST='59d5ccf466274d8e787db9cd65f911656e367e2e13c0cd1a9617b72a355e5664'


def samples(work,parent):
    seen=withheld(work)
    lock=load(work/'lock19.json')['data']
    for k in lock['text']:
        if not k.endswith('19'):
            seen.update(h(z[key]) for z in tests(parent,k) for key in ('input','expected'))
    path=work/'round8'/'text-revision'
    spec=load(path/'manifest.json')
    assert spec['sha']==digest(path/'examples.json')
    assert spec['register']==digest(path/'registry.json')
    assert spec['generator']==digest(ROOT/'conversetrain19.py')
    rows=load(path/'examples.json')
    registry=load(path/'registry.json')
    cache=path/'embeddings'
    index=load(cache/'index.json')
    assert index['source']==spec['sha']
    assert index['features']==digest(ROOT/'spans19.py')
    assert index['encode']==digest(ROOT/'embed19.py')
    assert index['model']==digest(parent/'model'/'context.onnx.z')
    assert set(registry)=={'train','valid'} and not set(registry['train']).intersection(registry['valid'])
    for split,n in (('train',106000),('valid',6500)):
        assert len(rows[split])==sum(spec['counts'][split].values())==n
        values={h(s) for s,_,_ in rows[split]}
        assert len(values)==n
        values.update(h(result('revision',s,m,at)) for s,m,at in rows[split])
        assert sorted(values)==registry[split] and not values&seen
        for round_id in range(1,8):
            folder=work/('round'+str(round_id) if round_id>1 else '')/'text-revision'
            assert digest(folder/'registry.json')==load(folder/'manifest.json')['register']
            old=load(folder/'registry.json')['valid' if split=='train' else 'train']
            assert not values.intersection(old)
        assert sum(t['size']for t in index[split])==n
        for item in index[split]:
            assert digest(cache/item['path'])==item['sha']
    return dict(manifest=spec,inputs=digest(cache/'index.json'),evaluationOverlap=0,crossSplit=0)


def verify_head(work,name='revision8'):
    steps={}
    for key in ('blendrev','round8/rev8','revision8'):
        p=work/key
        obj=load(p/'train.json')
        assert obj['parameters']==1016222 and obj['kind']=='revision'
        assert obj['weights']==digest(p/'head.safetensors')
        steps[key]=obj
    new=steps['round8/rev8']
    assert new['initial']==steps['blendrev']['weights']
    assert new['source']==load(work/'round8/text-revision/manifest.json')
    assert new['epochs']==len(new['history'])
    assert new['selected']==min(new['history'],key=lambda v:revision_quality(v['validation']))['epoch']
    merged=steps['revision8']
    assert merged['sources']==[steps['blendrev']['weights'],new['weights']]
    assert merged['selector']==digest(ROOT/'revblend19.py')
    assert merged['selected']==min(merged['history'],key=lambda v:v['objective'])['ratio']
    for label in ROUNDS:
        assert digest(work/label/'text-revision/examples.json')==merged['validation'][label]
    if name not in ('blendrev','revision8'):
        assert name.startswith('mentor') and name.isalnum()
        path=work/name
        m=load(path/'train.json')
        assert m['trainer']==digest(ROOT/'mentor19.py')
        assert m['weights']==digest(path/'head.safetensors')
        assert m['parameters']==merged['parameters'] and m['config']==merged['config']
        assert m['sources']==[steps['blendrev']['weights'],merged['weights']]
        assert m['args']['epochs']==len(m['history'])
        assert m['selected']==min(m['history'],key=lambda v:v['objective'])['epoch']
        for t in m['history']:
            metric=sum(score(t['panels'][label])for label in ROUNDS)/len(ROUNDS)
            assert abs(metric-t['objective'])<1e-10
        for label in ROUNDS:
            meta=work/label/'text-revision/embeddings/index.json'
            assert m['inputs'][label]==dict(samples=merged['validation'][label],cache=digest(meta))
        steps[name]=m
    return dict(selected=name,checkpoint=steps[name]['weights'],
                stages={k:dict(hash=digest(work/k/'train.json'),weights=t['weights'],
                               selected=t['selected']) for k,t in steps.items()})


def revision_quality(v):
    return v['loss']-.45*v['editExact']+.75*v['altered']/v['clean']


def reserve(work,parent,controls=True):
    info=verify(work,parent)
    assert info['total']==884 and info['manifest']==MANIFEST
    assert info['sessions']==179 and info['speakers']==288
    obj=load_run(work,NAME,'whole')
    reads=[v['heard']for v in obj['rows']]
    assert len(reads)==884 and all(len(s)==3 for s in reads)
    assert obj['script']==digest(ROOT/'record19.py')
    fields=dict(audio=obj['source'],observations=fingerprint(reads),inputs=fingerprint([s[0] for s in reads]))
    prior=load(parent/'model/generator.json')['checkpoint']
    outputs={}
    if controls:
        for label in ('1.8','4B'):
            doc=load(work/'baseline'/(NAME+'-'+label+'.json'))
            assert all(doc['key'][k]==v for k,v in fields.items())
            assert doc['key']['version']==label
            assert len(doc['results'])==884
            assert doc['outputs']==fingerprint([z['text']for z in doc['results']])
            if label=='4B':
                assert doc['model']==load(parent/'corpus18.json')['sayit']
                capped=[i for i,r in enumerate(doc['results'])if r.get('capped')]
                assert capped==doc.get('capped',[])
                assert all(doc['results'][i]['text']==reads[i][0]for i in capped)
                outputs['capped']=len(capped)
            else:
                assert doc['model']['checkpoint']==prior
                voice=load(work/'oral/prior'/(NAME+'.json'))
                assert voice['outputs']==fingerprint(voice['items']) and len(voice['items'])==884
                assert voice['source']==doc['outputs'] and voice['prompt']==fields['inputs']
                assert voice['audio']==fields['audio'] and voice['checkpoint']==prior
                outputs['1.8-preview']=voice['outputs']
            outputs[label]=doc['outputs']
    return dict(info=info,model=obj['model'],backend=obj['backend'],**fields,controls=outputs)


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('Assertions required')
    work,parent=map(Path,sys.argv[1:3])
    print('samples',samples(work,parent)['evaluationOverlap'])
    print('training',verify_head(work,sys.argv[3]if len(sys.argv)>3 else 'revision8')['selected'])
    print('reserve',reserve(work,parent,'--partial'not in sys.argv)['info']['total'])
