"""Rebuild provenance for word detection and its same-clip ablation."""
import argparse
from pathlib import Path
from collections import Counter

from field19 import load,save,digest,fingerprint,data
from pathdata19 import TRAIN
from voicedata19 import locations
from weights19 import TAPS
from earlyvoice19 import EARLY
import earlyvoice19

TRIALS=('softC','softD')
ROOT=Path(__file__).resolve().parent


def training(work,parent):
    records,meta=locations(work,parent)
    used={'train':set(),'validation':set()}
    for panel,rows in records.items():
        clips=data(work,panel if panel!='extension'else 'extension/conference19')
        for i,key,split,frames,labels in rows:
            assert key==clips[i]['sha256'] and key not in used['train'] and key not in used['validation']
            used[split].add(key)
            for k,t,quality,n,drop in labels:
                assert 0<=k<64 and 0<=t<frames and quality in (0,1,2) and 0<=drop<=n<=3
    assert not used['train'] & used['validation']
    prior=load(work/'junctionC/registry.json')
    # The older junction model excludes failed text alignments. The
    # spotter only needs the waveform and retains all 1,656 validation turns.
    complete={z['sha256']for z in data(work,TRAIN[0])if z['split']=='validation'}
    assert used['validation']==complete and len(complete)==1656
    assert set(prior['trainPCM']['validation'])<=complete
    assert not set(prior['trainPCM']['train'])&complete
    permitted={z['sha256']for name in ('conference19','speech19','aishelltrain','extension/conference19')
               for z in data(work,name)}
    assert used['train']|used['validation']<=permitted
    proof=meta['proof']
    assert proof['pcm']=={k:fingerprint(sorted(v))for k,v in used.items()}
    assert proof['clips']=={k:len(v)for k,v in used.items()}
    assert proof['days']['validation']==prior['days']['validation']
    assert not set(proof['days']['train'])&set(proof['days']['validation'])
    trials={}
    for tag,levels in zip(TRIALS,(TAPS,EARLY),strict=True):
        log=load(work/tag/'train.json')
        for key,h in log['code'].items():
            assert h==digest(ROOT/(key+'.py'))
        assert log['source']==digest(work/'wordpath/registry.json')
        assert log['counts']==meta['totals'] and log['complete'] and log['tag']==tag
        assert log['levels']==list(levels) and log['parameters']==138208
        assert log['weights']==digest(work/tag/'voicing.safetensors')
        assert len(log['history'])==log['epochs']==15
        assert log['strength']==3.2 and (log['seed'],log['peak'],log['focus'])==(191705,.003,1.)
        top=max(log['history'],key=lambda row:row['ap'])
        assert top['epoch']==log['selected'] and top['ap']==log['best']
        assert top['missing']==meta['totals']['validation']['missing']
        for name in TRAIN:
            if tag==TRIALS[1]:
                actual=earlyvoice19.check(work,name)[3]
            else:
                path=(work/'extension/layers/conference19.fp16' if name=='extension'else
                      work/'layers'/(name+'.fp16'))
                actual=digest(path)
                assert actual==proof['inputs'][name]['features']
            assert log['features'][name]==actual
        trials[tag]=dict(weights=log['weights'],taps=log['levels'],report=digest(work/tag/'train.json'),
                         held=top)
        print(tag,top['epoch'],top['ap'],flush=True)
    return dict(registry=digest(work/'wordpath/registry.json'),counts=meta['totals'],trials=trials,
                members=proof['pcm'],days=proof['days'])



def reductions(work,parent,stats,records,run):
    """Check the teacher and its student, separately from the C/D tap trial."""
    from reduced19 import check as inspect
    from reducedcheck19 import summarize
    from voiceablate19 import PANELS
    from record19 import load_run
    teacher=load(work/'softC/train.json')
    assert teacher['weights']==stats['trials']['softC']['weights']
    total=Counter()
    extra_features={}
    for panel in TRAIN:
        extra,doc=inspect(work,records,panel)
        extra_features[panel]=dict(activations=doc['hash'],metadata=digest(work/'reduced'/(panel+'.json')))
        total.update(augmentations=len(extra),frames=sum(z[2]for z in extra))
    assert total['augmentations']==17443
    settings={'softE':(191972,.00065,1.45,.22),'softF':(191975,.00053,3.2,.52)}
    panel=run.with_suffix('.union.json')
    ab=load(panel)
    tags=[row['tag']for row in ab['protocol']['variants']]
    assert tags in (['softC',*settings],['softC',*settings,'softG'])
    for tag,setup in settings.items():
        meta=load(work/tag/'train.json')
        assert meta['complete'] and meta['tag']==tag
        assert meta['parent']==teacher['weights']
        assert all(teacher[k]==meta[k] for k in ('levels','features','parameters','source','counts'))
        assert (meta['seed'],meta['peak'],meta['strength'],meta['retain'])==setup
        assert meta['epochs']==len(meta['history'])==7
        assert meta['weights']==digest(work/tag/'voicing.safetensors')
        assert meta['additional']==extra_features and meta['augmentation']==dict(total)
        for k,h in meta['code'].items():
            assert h==digest(ROOT/(k+'.py'))
        top=max(meta['history'],key=lambda z:z['ap'])
        assert top['ap']==meta['best'] and top['epoch']==meta['selected']
        stats['trials'][tag]=dict(weights=meta['weights'],taps=meta['levels'],held=top,
            report=digest(work/tag/'train.json'),parent=meta['parent'],augmentation=dict(total),
            training=dict(zip(('seed','peak','strength','retain'),setup,strict=True)))
    if 'softG' in tags:
        from blendvoice19 import verify
        mixed,top=verify(work)
        stats['trials']['softG']=dict(weights=mixed['weights'],taps=mixed['levels'],held=top,
            report=digest(work/'softG/train.json'),parents=mixed['parents'],
            gridSize=len(mixed['history']),grid=fingerprint(mixed['history']))
    rare={}
    for name in tags:
        score=load(work/name/'held.json')
        logged=stats['trials'][name]
        assert score['head']==logged['weights'] and score['training']==logged['report']
        assert score['script']==digest(ROOT/'held19.py')
        assert score['validation']['full']=={k:logged['held'][k]for k in ('ap','at','n','missing')}
        assert len(score['locations'])==logged['held']['missing']==26
        rare[name]=dict(extra=score['validation']['rare'],at=score['atPrecision'],
                        digest=digest(work/name/'held.json'))
    assert len({load(work/tag/'held.json')['inputs']for tag in tags})==1
    result=load(run)
    assert digest(panel)==result['source'] and result['protocol']==ab['protocol']
    how=result['protocol']
    assert how['source']==digest(ROOT/'reducedcheck19.py')
    assert list(ab['inputs'])==PANELS
    for v,k in zip(how['variants'],tags,strict=True):
        tr=stats['trials'][k]
        assert v==dict(weights=tr['weights'],tag=k,levels=tr['taps'],parameters=138208)
    for k,item in ab['inputs'].items():
        clips=data(work,k)
        drafts=load_run(work,k,'whole')['rows']
        assert item==dict(n=len(clips),audio=fingerprint([z['sha256']for z in clips]),
                          draft=fingerprint([z['heard'][0]for z in drafts]))
    seen=set()
    for (name,i,pt),row in zip(ab['cases'],result['rows'],strict=True):
        assert (name,i) not in seen and 0<=i<ab['inputs'][name]['n']
        seen.add((name,i))
        assert any(pt) and name==row['name'] and i==row['i']
        assert len(row['observations'])==len(tags)
        for obs,p in zip(row['observations'],pt,strict=True):
            assert obs['profile']==bool(p) and obs['score']<=row['source']
            assert not obs['weak'] or obs['profile']
            assert not obs['score'] or obs['changed']
    scores=summarize(result['rows'],tags)
    assert scores==result['scores']
    return dict(inputs=digest(panel),run=digest(run),method=how,validation=rare,
                development=sum(r['n']for r in ab['inputs'].values()),union=len(seen),scores=scores)


def pick(stats,ablation):
    """Keep the teacher's accepted words, useful prompts and time marks.

    On the union a loss of an earlier improvement or a new error is a
    veto, even if the net metric improves. Break ties by temporal AP on
    the separate validation split. This is a development decision.
    """
    raw=load(ablation)
    trials=raw['protocol']['variants']
    assert trials[0]['tag']=='softC'
    report={}
    valid=[]
    for i,variant in enumerate(trials):
        tag=variant['tag']
        held=stats['trials'][tag]['held']
        net=raw['scores'][tag]
        fails=Counter()
        for z in raw['rows']:
            prev=z['observations'][0]
            now=z['observations'][i]
            fails.update(error=int(now['score']<0),lostEdit=int(prev['score']>0 and
                       (now['score']<prev['score'] or prev['output']!=now['output'])),
                       lostCue=int(prev['weak'] and not now['weak'] and now['score']<=0),
                       lostMark=int(prev['marker'] and not now['marker'] and now['score']<=0))
        if not sum(fails.values()):
            valid.append((net['score'],net['better'],held['ap'],-i,tag))
        report[tag]=dict(fails)
    assert valid
    return dict(selected=max(valid)[-1],failures=report,eligible=[v[-1]for v in valid],
                rule='retain accepted edits and cues, no worsening, then net gain, wins and validation AP')


def check(work,parent,root,ablation,reduced=None):
    from voiceablate19 import PANELS
    from record19 import load_run
    stats=training(work,parent)
    if reduced:
        stats['reduction']=reductions(work,parent,stats,locations(work,parent)[0],reduced)
    parts=load(root/'budget19.json')['tensors']
    kept,=[k for k,v in stats['trials'].items()if parts['voicing']['checkpoint']==v['weights']]
    runs=load(ablation)
    assert runs['method']==digest(ROOT/'voiceablate19.py') and list(runs['inputs'])==PANELS
    for name,a in runs['inputs'].items():
        src=data(work,name)
        assert len(src)==a['n'] and fingerprint([z['sha256']for z in src])==a['audio']
        drafts=load_run(work,name,'whole')['rows']
        assert fingerprint([z['heard'][0]for z in drafts])==a['drafts']
    if kept in TRIALS:
        idx=TRIALS.index(kept)
        assert runs['policies'][idx]==load(root/'model/generator.json')['checkpoint']
    if reduced:
        from bench19 import runtime
        assert stats['reduction']['method']['code']==runtime(root)
        stats['choice']=pick(stats,reduced)
        assert kept==stats['choice']['selected']
        assert stats['reduction']['method']['model']==runs['policies'][0]
        assert kept in stats['reduction']['scores'] and stats['reduction']['scores'][kept]['worse']==0
    for i,k in enumerate(TRIALS):
        path=ablation.with_suffix('.'+str(i)+'.json')
        info=load(path)
        assert info['source']==digest(ablation)
        totals=Counter()
        for (name,n,pos),z in zip(runs['cases'],info['results'],strict=True):
            assert name==z['name'] and z['n']==n and z['profile']==(pos[i]is not None)
            totals.update({key:int(z[key])for key in ('profile','changed','cued','score','manual','literal')})
            totals.update(worse=int(z['score']<0),better=int(z['score']>0),
                          damaged=int(z['same'] and z['score']<0))
        assert dict(totals)==info['summary']
        stats['trials'][k].update(ablation=info['summary'],file=digest(path))
    stats.update(selected=kept,ablation=digest(ablation),policy=runs['implementation'],
                 development=sum(z['n']for z in runs['inputs'].values()),union=len(runs['cases']))
    return stats


if __name__=='__main__':
    assert __debug__
    p=argparse.ArgumentParser()
    p.add_argument('work',type=Path)
    p.add_argument('parent',type=Path)
    a=p.parse_args()
    print(training(a.work,a.parent)['counts'])

