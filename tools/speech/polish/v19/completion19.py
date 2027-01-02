"""Extend the first immutable audit with the second reserve and localization trials.

The first reserve became development data after its primary score. The
second is locked independently. This code verifies the raw waveforms,
training membership and paired input fingerprints, never scores a model.
"""
import argparse
from pathlib import Path
from collections import Counter
from field19 import load,save,digest,fingerprint,data,h
from additional19 import prepare,blocked,PANELS
from record19 import load_run
from written19 import tests
from integrity19 import TRAIN,ROOT
from pathdata19 import assemble
from envelopebuild19 import join,concat_digest

SECOND='renew19'
ORIGINAL='4e2a846705ed2fe510b327c3534ee46cddcf5c5756889cbbea3e99f85b9fd1e4'


def evaluation(work,parent,controls=True):
    assert digest(work/'lock19.json')==ORIGINAL
    original=load(work/'lock19.json')
    before=original['data']
    extra=prepare(work,parent,False)
    assert extra['origin']==ORIGINAL
    q=load(work/'written'/(SECOND+'.lock.json'))
    items=tests(parent,SECOND)
    assert q['task']==digest(ROOT/(SECOND+'.json')) and q['content']==fingerprint(items)
    assert len(items)==q['n']==416 and q['inputs']==fingerprint([z['input'] for z in items])
    seen,_,pcm=blocked(work,parent)
    for name in PANELS:
        rows=data(work,name)
        assert len(rows)==PANELS[name][1] and len({r['sha256'] for r in rows})==len(rows)
        more={r['sha256'] for r in rows}
        assert not(more&(seen|pcm))
        assert not {h(r['expected']) for r in rows}&seen
        pcm.update(more)
        seen.update(h(r['expected'])for r in rows)
    prompts={h(r[k]) for r in items for k in ('input','expected')}
    assert not prompts&seen
    old=load(parent/'corpus18.json')['sayit']
    prior=load(parent/'model/generator.json')['checkpoint']
    paired={}
    for name in PANELS:
        pack=load_run(work,name,'whole')
        heard=[z['heard'] for z in pack['rows']]
        assert len(heard)==PANELS[name][1] and all(len(s)==3 for s in heard)
        assert pack['script']==digest(ROOT/'record19.py')
        fields=dict(audio=pack['source'],observations=fingerprint(heard),inputs=fingerprint([v[0] for v in heard]))
        outputs={}
        if controls:
            for label in ('1.8','4B'):
                obj=load(work/'baseline'/(name+'-'+label+'.json'))
                assert len(obj['results'])==len(heard)
                assert all(obj['key'][key]==value for key,value in fields.items())
                assert obj['key']['version']==label
                assert obj['outputs']==fingerprint([z['text'] for z in obj['results']])
                allowed=[digest(ROOT/'baseline19.py')]
                if label=='4B':
                    assert obj['model']==old
                    limited=[i for i,r in enumerate(obj['results']) if r.get('capped')]
                    assert limited==obj.get('capped',[])
                    if limited:
                        assert all(obj['results'][i]['text']==heard[i][0] for i in limited)
                        outputs['limited']=len(limited)
                        allowed.append(digest(ROOT/'bounded19.py'))
                else:
                    assert obj['model']['checkpoint']==prior
                assert obj['key']['script'] in allowed
                outputs[label]=obj['outputs']
        paired[name]=dict(**fields,outputs=outputs,model=pack['model'],backend=pack['backend'])
    written={}
    if controls:
        for label in ('4B','1.8'):
            doc=load(work/'written/previous'/(SECOND+'-'+label+'.json'))
            assert doc['data']==q['content'] and len(doc['results'])==len(items)
            assert doc['outputs']==fingerprint(doc['results'])
            if label=='4B':
                assert doc['info']==old
            else:
                assert doc['info']['checkpoint']==prior
            written[label]=doc['outputs']
    report=dict(paired=paired,controls=written,addition=extra,text=q,trainingOverlap=0,pastOverlap=0,
        nAudio=sum(row['n'] for row in extra['audio'].values()),commonSpeakersPossible=True,
        originalRegistries=len(before['registries']),originalPCMs=before['uniquePcm'])
    print('reserved',report['nAudio'],len(items),'previous',report['originalRegistries'],'ok',flush=True)
    return report


def training(work,parent,tags):
    baseline=load(work/'lock19.json')['data']['audio']
    valid=load(work/'junctionC/registry.json')
    permitted={r['sha256']for name in TRAIN+['extension/conference19']for r in data(work,name)}
    excluded={r['sha256']for name in [*baseline.keys(),*PANELS]if name not in TRAIN
               and not name.startswith('extension/') for r in data(work,name)}
    assert not permitted&excluded
    result={}
    visited={}
    for tag in tags:
        kind,inputs,name=tag.split('/')
        assert kind in ('wavefit','pathfit') and name.isalnum()
        panels=inputs.split('-')
        k=kind,inputs
        if k not in visited:
            group=(join if kind=='wavefit' else assemble)(work,parent,panels)
            assert group==work/kind/inputs
            folder='waveforms' if kind=='wavefit' else 'paths'
            file=group/'junction/data.json'
            spec=load(file)
            assert spec['hash']==concat_digest([work/folder/(x+'.fp16')for x in panels])
            u={s:sorted({rec[-1] for rec in spec['records'] if rec[1]==s})for s in ('train','validation')}
            assert u['validation']==valid['trainPCM']['validation']
            assert not set(u['train'])&set(u['validation'])
            assert (set(u['train'])|set(u['validation']))<=permitted
            assert not set(spec['days']['train'])&set(spec['days']['validation'])
            assert spec['days']['validation']==valid['days']['validation']
            visited[k]=(group,spec,digest(file),u)
        group,spec,sha,used=visited[k]
        path=group/name
        train=load(path/'train.json')
        record=load(path/'registry.json')
        assert train['source']==record['source']==sha
        assert digest(path/'registry.json')==train['registry']
        assert record['trace']==spec['sources'] and record['counts']==spec['counts']
        assert record['trainPCM']==used and record['days']==spec['days']
        assert record['implementation']==[digest(ROOT/(s+'.py')) for s in ('junctiontrain19','sequences19')]
        assert train['weights']==digest(path/'junction.safetensors')
        assert max(z['score'] for z in train['history'])==train['score']==train['history'][train['selected']-1]['score']
        assert len(train['history'])==train['training']['epochs']
        result[tag]=dict(sha256=train['registry'],weights=train['weights'],data=sha,config=digest(path/'train.json'),
                train=len(used['train']),validation=len(used['validation']),counts=record['counts'],score=train['score'])
        print(tag,'ok',result[tag]['train'],result[tag]['validation'],train['score'],flush=True)
    return result


def freeze(args):
    work,parent=args.work,args.parent
    from audit19 import extra
    from arraysets19 import SINGLE,MIXED
    from turnreserve19 import NAME
    update,real,rooms=extra(work,parent,not args.partial)
    data=evaluation(work,parent,not args.partial)
    trials=training(work,parent,args.trials)
    if args.partial:
        return
    assert args.output and args.lock
    original=load(work/'lock19.json')
    stage=load(args.lock)
    assert all(original[k]==stage[k] for k in original if k!='policy')
    assert original['policy']['evaluators']==stage['policy']['evaluators']
    tensors=load(args.root/'budget19.json')['tensors']
    assert tensors['spoken']['checkpoint']==update['weights']
    assert tensors['revision']['checkpoint']==update['stages']['blendrev']['weights']
    assert tensors['separate']['checkpoint']==load(work/'iso50/train.json')['weights']
    selected=tensors['junction']['checkpoint']
    assert selected in [z['weights']for z in trials.values()]
    assert load(args.root/'model/generator.json')['checkpoint']==stage['policy']['model']
    from voiceproof19 import check as voice_proof
    voicing=voice_proof(work,parent,args.root,args.ablation or work/'word648.json',args.reduced)
    from stream19 import verify as verify_blocks
    blocks=verify_blocks(work)
    extras={k:digest(ROOT/(k+'.py'))for k in
            ('pathdata19','lattice19','envelope19','envelopebuild19','changeset19','blindlisten19',
             'additional19','completion19','secondary19','turnreserve19','arraysets19','microphones19',
             'audit19','roundproof19','adapter19','adapt19','mentor19','paracheck19','stream19','streamcheck19',
             'turntruth19','crowdreport19','earcheck19','callbacks19','hedge19','valuecheck19',
             'named19','attachment19','trailing19','onset19','voicedata19','voicefit19','voiceablate19',
             'sameinput19','pairblind19','clustercheck19','blendvoice19','reducedcheck19','reducedfit19','reduced19','held19',
             'voiceproof19','earlyvoice19','voicing19','voicelist19','weakword19','jointvoice19',
             'compression19','continuity19','rhotic19','singles19','binding19','bindingbench19','retime19','planbench19','scopebench19','scopescore19','protection19','unfold19','verifyfast19','precompute19','replay19')}
    record=dict(version='1.9',first=ORIGINAL,final=digest(args.lock),selection=trials,selected=selected,
        blocks=blocks,reserve=data,spoken=update,oral=real,rooms=rooms,voicing=voicing,additionalEvaluators=extras,
        confirmation=[*PANELS,SECOND,NAME,SINGLE,MIXED],
        earlierConfirmationReusedAsDevelopment=original['confirmation'],
        primary='Paired character error and damage of previously exact raw drafts. No gap hints.',
        secondary='Natural consecutive-Han gaps, burden of manual review and authored contrast pairs.')
    if args.output.exists():
        assert record==load(args.output)
    else:
        save(args.output,record)
    print('locked',digest(args.output))


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('Assertions required')
    p=argparse.ArgumentParser()
    for name in ('work','parent'):
        p.add_argument(name,type=Path)
    p.add_argument('trials',nargs='+')
    p.add_argument('--output',type=Path)
    p.add_argument('--lock',type=Path)
    p.add_argument('--root',type=Path)
    p.add_argument('--ablation',type=Path)
    p.add_argument('--reduced',type=Path)
    p.add_argument('--partial',action='store_true')
    freeze(p.parse_args())
