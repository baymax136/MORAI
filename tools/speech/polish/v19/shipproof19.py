"""Recheck corpus isolation and replay identities without displaying or scoring examples.

The first two evaluations are development data. No 1.9 prediction is
required for this stage. Only emit counts, hashes and software versions.
"""
from pathlib import Path
from types import SimpleNamespace
import argparse,sys,hashlib
from field19 import raw,data,h,digest,fingerprint,load,save
from record19 import load_run
from bench19 import runtime
from shipcheck19 import HEADS,read_model,verify,FILE,RECORD
from safetensors.numpy import load_file
import finalspeech19,freshintent19,sessions19,turnaudit19,realblocks19,sessionbench19,followtest19,written19

ROOT=Path(__file__).resolve().parent
LOCK='0099ecc230b17e5c7f1e2eb3f6bead7506039161592a81bf1d4738ac7a1ea295'
ROUND2='cd0ae722bc6e266c4dc560a92780a9540f0181d5bd544123d2dda3f4bfb633cc'
TEXT='5e2eddc6fc2dc3c4b0e29d2971676d78faf00d09f742324e5bfbfc8b627a807d'
SPEECH='e7f64410b3c29ffb247a3aba8831255507717e6eaf6303c1c0393bd0de5d0660'
SHORT='b1807878658bd8b2767055a722516d3088ec3bae9e2bef726fd0531ba3346d03'
PAIRED='68554586e2e720b0885f7abe9458aa7de7c036a9d15f3294d50f9d69e5673da0'
QWEN='034c557fe92ff8fcd9a9c041cbdaad347be0a86a58d3a348f63cf3f0180879d0'
ENGINE='1d4f8d5a6142608823abd63fe027e3198eaba3521224082c569d5c58c1bb0720'
THIRD=[*finalspeech19.FINAL,'finaloral19']
SOURCES=dict(conference19='conference19',extension='extension/conference19',speech19='speech19',aishelltrain='aishelltrain')
EDITS=dict(turn='editsMix',dialog='editsDialog',fluent='smoothB')


def unchanged(mapping):
    for k,v in mapping.items():
        assert digest(ROOT/(k+'.py'))==v,k


def seals(work):
    assert digest(work/'lockRelease.json')==LOCK
    assert digest(work/'confirmation19.json')==ROUND2
    assert digest(work/'finalspeech19.json')==SPEECH
    assert digest(ROOT/'finaltext19.json')==TEXT
    assert digest(work/'partition-plan.json')==SHORT
    assert digest(work/'partition-inputs.json')==PAIRED
    old=load(work/'lockRelease.json')
    previous=load(work/'confirmation19.json')
    assert previous['final']==LOCK and previous['first']==digest(work/'lock19.json')
    unchanged(old['policy']['evaluators'])
    unchanged(previous['additionalEvaluators'])
    assert previous['earlierConfirmationReusedAsDevelopment']==old['confirmation']
    return dict(old=LOCK,second=ROUND2,first=previous['first'],audio=SPEECH,text=TEXT,parts=SHORT,replay=PAIRED)


def stimulus(work,parent):
    # Reconstruct complete selection, including overlaps in source times.
    speech=finalspeech19.prepare(work,parent)['panels']
    assert sum(d['n'] for d in speech.values())==11600
    assert freshintent19.verify(work,parent)['total']==961
    assert sessions19.confirm(work,parent)['total']==255
    tasks={}
    used=set()
    text=set()
    for panel in [*THIRD,'sessions19']:
        rows=data(work,panel)
        pcm=[r['sha256']for r in rows]
        labels=[r['expected']for r in rows]
        scope={h(s) for s in labels}
        assert len(set(pcm))==len(scope)==len(rows)
        assert not used.intersection(pcm) and not text.intersection(scope)
        used.update(pcm)
        text.update(scope)
        seconds=sum(len(raw(work,r)) for r in rows)/32000
        tasks[panel]=dict(n=len(rows),seconds=round(seconds,3),audio=fingerprint(pcm),
                          labels=fingerprint(labels),manifest=fingerprint(rows))
    inputs=written19.tests(parent,'finaltext19')
    stamp=written19.audit(work,parent,'finaltext19',inputs)
    assert stamp==load(work/'written/finaltext19.lock.json') and stamp['n']==560
    assert stamp['task']==TEXT and not any(stamp['overlap'].values())
    words={h(z[k])for z in inputs for k in ('input','expected')}
    assert not text&words
    protected=text|words
    prior=load(work/'lockRelease.json')['data']
    for name in {*prior['audio'],*prior['synthetic'],*finalspeech19.EXTRA}:
        for r in data(work,name):
            assert r['sha256']not in used and h(r['expected'])not in protected,name
    assert len(used)==12816
    print('verified sources',len(used),len(inputs),flush=True)
    return dict(audio=tasks,authored=stamp,uniquePCM=len(used),sourceGuard=True,
                commonSpeakersPossible=True),used,protected


def additions(work,parent,used,protected):
    # Check all extra training identities. Registries contain sentence
    # digests only. Sessions were sampled after the last turn training.
    trained={}
    bank={}
    for key,(tag,kind) in HEADS.items():
        path=work/tag
        spec=bank[key]=load(path/'train.json')
        assert '4080'in spec['device']
        assert digest(path/(kind+'.safetensors'))==spec['weights']
        unchanged(spec['code'])
        trained[key]=dict(checkpoint=spec['weights'],metadata=digest(path/'train.json'),
                          selected=spec['selected'],device=spec['device'])
        if key in EDITS:
            corpus=work/EDITS[key]
            info=spec['source']
            assert info==load(corpus/'manifest.json')
            assert info['registry']==digest(corpus/'registry.json')
            assert info['sha']==digest(corpus/'examples.json')
            unchanged(info['sourceCode'])
            parts=load(corpus/'registry.json')
            assert not set(parts['train'])&set(parts['valid'])
            assert not protected.intersection(parts['train']+parts['valid'])
            audit=load(corpus/'isolation.json')
            assert audit['registry']==info['registry'] and audit['training']==info['sha']
            assert all(sum(v.values())==0 for v in audit['overlap'].values())
            trained[key].update(registry=info['registry'],sizes=info['sizes'],overlap=0)
        print('verified head',key,flush=True)
    assert bank['dialog']['initial']==bank['turn']['weights']
    early=bank['early']['source']
    assert not any(early['proof']['intersections'].values())
    for name,value in early['files'].items():
        assert digest(work/'phones1014'/name)==value
    traces=early['proof']['training']
    assert set(traces)==set(SOURCES)
    pcms=set()
    for k,panel in SOURCES.items():
        items=data(work,panel)
        assert fingerprint(items)==traces[k]['manifest']
        for r in items:
            assert r['sha256']not in used and h(r['expected'])not in protected
            pcms.add(r['sha256'])
    for k in EDITS:
        assert bank[k]['source']['source']==traces['conference19']
    src={}
    for head in ('timing','repeatTiming','candidate','coverage'):
        folder=work/HEADS[head][0]
        path=folder/('sources.json' if head=='coverage'else 'source.json')
        assert digest(path)==bank[head]['source']
        src[head]=load(path)
        assert set(src[head])==set(SOURCES)
        for k,v in src[head].items():
            if head=='coverage':
                assert v['source']['key']==k and v['source']['model']==bank['early']['weights']
                assert v['source']['source']==src['timing'][k]['hash']
            else:
                assert v['config']['utterances']['source']==traces[k]
        trained[head]['trace']=bank[head]['source']
    assert src['timing']==src['repeatTiming']
    return dict(heads=trained,pcmInventory=len(pcms),featureChecks=True,
                repeatedWaveform=0,normalizedTextOverlap=0,source=fingerprint(traces))

def matches(w,parent,source):
    worker=load(parent/'corpus18.json')['sayit']
    prior=load(parent/'model/generator.json')['checkpoint']
    paired={}
    for name in THIRD:
        stamp=source['audio'][name]
        pack=load_run(w,name,'whole')
        heard=[r['heard'] for r in pack['rows']]
        assert len(heard)==stamp['n'] and all(len(r)==3 for r in heard)
        assert pack['source']==stamp['audio']
        assert pack['model']==QWEN and pack['engine']==ENGINE and pack['backend']=='Vulkan0'
        assert pack['script']==digest(ROOT/'record19.py')
        fields=dict(audio=pack['source'],observations=fingerprint(heard),inputs=fingerprint([v[0]for v in heard]))
        results={}
        for label in ('1.8','4B'):
            path=w/'baseline'/(name+'-'+label+'.json')
            obj=load(path)
            outputs=[r['text'] for r in obj['results']]
            assert len(outputs)==len(heard) and obj['outputs']==fingerprint(outputs)
            assert all(obj['key'][k]==v for k,v in fields.items()) and obj['key']['version']==label
            allowed=[digest(ROOT/'baseline19.py')]
            if label=='4B':
                allowed.append(digest(ROOT/'bounded19.py'))
                assert obj['model']==worker
                capped=[i for i,z in enumerate(obj['results']) if z.get('capped')]
                assert capped==obj.get('capped',[])
                assert all(outputs[i]==heard[i][0]for i in capped)
            else:
                assert obj['model']['checkpoint']==prior
            assert obj['key']['script']in allowed
            results[label]=dict(file=digest(path),outputs=obj['outputs'])
        paired[name]=dict(**fields,results=results,limited=len(capped))
    assert realblocks19.freeze(w)==load(w/'partition-plan.json')
    blocks=realblocks19.verify(w)
    assert blocks==load(w/'partition-inputs.json')
    for panel in blocks['panels']:
        assert load(w/'blocks'/(panel+'-4B.json'))['meta']==worker
        assert load(w/'blocks'/(panel+'-1.8.json'))['meta']['model']==prior
    args=SimpleNamespace(work=w,parent=parent,suite='third')
    a,b=(sessionbench19.read(args,k) for k in ('1.8','4B'))
    assert b['model']['worker']==worker and a['model']['model']==prior
    assert fingerprint([v['draft']for v in a['rows']])==b['model']['drafts']
    long=dict(drafts=b['model']['drafts'],parent=a['outputs'],stock=b['outputs'],
              limited={k:sum(r[k] for r in b['rows'])for k in ('fullCap','cap')})
    text=source['authored']
    original={}
    contextual={}
    meta=followtest19.attribution(followtest19.cases(parent,'third'))
    assert meta['n']==866
    for label in ('1.8','4B'):
        z=load(w/'written/previous'/('finaltext19-'+label+'.json'))
        assert z['data']==text['content'] and len(z['results'])==text['n']
        assert z['outputs']==fingerprint(z['results'])
        assert z['info']==worker if label=='4B' else z['info']['checkpoint']==prior
        original[label]=z['outputs']
        doc=load(followtest19.file(args,label))
        assert doc['key']==meta and len(doc['results'])==meta['n']
        assert doc['outputs']==fingerprint(doc['results'])
        assert doc['model']['stock']==worker if label=='4B' else doc['model']['checkpoint']==prior
        contextual[label]=doc['outputs']
    print('verified paired controls',sum(r['limited'] for r in paired.values()),flush=True)
    return dict(audio=paired,written=original,history=dict(**meta,outputs=contextual),partition=blocks,
                long=long,model=QWEN,engine=ENGINE,backend='Vulkan0',worker=worker,previous=prior)


def prove(w,p):
    origin=seals(w)
    source,used,text=stimulus(w,p)
    training=additions(w,p,used,text)
    pairs=matches(w,p,source)
    return dict(seals=origin,corpora=source,training=training,inputs=pairs,script=digest(Path(__file__)))


def seal(work,parent,root,training,proof):
    initial=prove(work,parent)
    assert initial==load(proof)
    weights=load(training/RECORD)
    assert digest(training/FILE)==weights['weights']
    assert weights['files']==runtime(root) and weights['lock']==LOCK and weights['confirmation']==ROUND2
    meta=read_model(root)
    assert meta==load(training/'budget19.json')
    verify(meta,weights,load_file(str(training/FILE)))
    for key,value in initial['training']['heads'].items():
        assert value['checkpoint']==meta['tensors'][key]['checkpoint']
    assert all(digest(root/f)==v for f,v in weights['frontend'].items())
    policy=load(ROOT/'protocol19.json')
    for name in policy['evaluators']:
        assert (ROOT/name).is_file(),name
    components={f.name:digest(f)for f in sorted(ROOT.iterdir())
                if f.suffix in ('.py','.ps1','.cs','.cmd','.in') and f.is_file()}
    build={f.relative_to(root).as_posix():digest(f) for f in sorted(root.rglob('*'))
           if f.is_file()and f.suffix in ('.cs','.exe','.cmd','.py','.json')}
    return dict(version='1.9',evidence=digest(proof),corpora=initial['corpora'],
                model=meta['checkpoint'],bytes=meta['bytes'],files=runtime(root),
                implementation=components,build=build,training=weights['weights'],metadata=digest(training/RECORD),
                evaluators={k:digest(ROOT/k)for k in policy['evaluators']},protocol=policy,
                policy=digest(ROOT/'protocol19.json'))


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Assertions required')
    p=argparse.ArgumentParser()
    p.add_argument('mode',choices=['audit','lock'])
    for key in ('work','parent','proof'):
        p.add_argument(key,type=Path)
    for key in ('root','training','output'):
        p.add_argument('--'+key,type=Path)
    a=p.parse_args()
    if a.mode=='audit':
        q,path=prove(a.work,a.parent),a.proof
    else:
        if not all((a.root,a.training,a.output)):p.error('Missing build, training checkpoint or lock destination')
        q,path=seal(a.work,a.parent,a.root,a.training,a.proof),a.output
    if not path.exists():save(path,q)
    assert load(path)==q
    print(a.mode,digest(path),flush=True)
