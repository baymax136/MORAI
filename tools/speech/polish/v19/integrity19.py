"""Disjointness and pre-score fingerprint. Never publish audio or private inference caches."""
from pathlib import Path
import argparse
from types import SimpleNamespace
from voice19 import PARTS,plan
from field19 import digest,load,save,data,h,raw,fingerprint,letters
from written19 import tests,REGISTRIES,PRIOR
from pairscore19 import pairs
from bench19 import DEV,NEW,runtime
from score19 import RESERVE
from record19 import load_run
from export19 import parent_files
from passage19 import LONG
from twins19 import PAIRS
from concurrent19 import SPLIT as SIMULTANEOUS

TRAIN='speech19 fleurstrain foreigntrain aishelltrain conference19'.split()
CALIBRATE=[*DEV,'pausedev',*NEW,'pause19',*PAIRS['Eval'],LONG['Eval']]
CONFIRM=[*RESERVE,*PAIRS['Test'],LONG['Test']]
ROOT=Path(__file__).resolve().parent


def extra_panels(work):
    return [name for name in ('restart19','hesitatedev','hesitate19','intent19','nearbydev','nearby19','flowdev','flow19')
            if (work/name/'manifest.json').exists()]


def check_extensions(work,parent,targets,verified_pcm):
    checks={}
    family=sorted(z for z in work.glob('iso*') if z.is_dir() and
                  (z/'train.json').is_file() and (z/'filter.safetensors').is_file())
    if family:
        index=load(work/'voiceset'/'manifest.json')
        assert index['pcm']==digest(work/'voiceset'/'train.pcm')
        assert index['source']==fingerprint(index['rows'])
        expected=load(work/'dual15'/'registry.json')
        assert index['registry']==digest(work/'dual15'/'registry.json')
        bysplit={}
        talkers={}
        for split in ('train','validation'):
            rows=[item for item in index['rows'] if item['phase']==split]
            bysplit[split]={item['key'] for item in rows}
            talkers[split]={item['speaker'] for item in rows}
            assert {v['pcm'] for v in rows}<=verified_pcm
            assert bysplit[split]<=set(expected[split])
            assert not bysplit[split]&targets
        assert not talkers['train']&talkers['validation']
        sources={digest(z/'filter.safetensors') for z in family}
        for z in family:
            meta=load(z/'train.json')
            reg=z/'registry.json'
            assert meta['kind']=='separate' and meta['registry']==digest(reg)
            assert meta['weights']==digest(z/'filter.safetensors')
            assert {k:set(v) for k,v in load(reg).items()}==bysplit
            assert all(meta['inputs'][k]==index[k] for k in meta['inputs'])
            if meta['training'].get('initial'):
                assert meta['training']['initial'] in sources
            if 'teacher' in meta['training']:
                proof=meta['training']['teacher']
                assert digest(ROOT/'acousticloss19.py')==proof['method']
                assert digest(ROOT/'encoder19.py')==proof['encoder']
                assert digest(work/'dual17'/'reader.safetensors')==proof['reader']
            checks[z.name]=dict(sha256=digest(reg),selected=meta['selected'],weights=meta['weights'],
                 trainingHashes=len(bysplit['train']),validationHashes=len(bysplit['validation']),
                 trainingSpeakers=len(talkers['train']),validationSpeakers=len(talkers['validation']),
                 trainingOverlap=0,validationOverlap=0,source=index['source'],pcm=index['pcm'])
    learners=sorted(z for z in work.glob('absence*') if z.is_dir() and
                  (z/'train.json').is_file() and (z/'absence.safetensors').is_file())
    if learners:
        from primary19 import PANELS,check
        from traces19 import feature_key
        path=work/'missing'/'input.json'
        info=load(path)
        assert info['hash']==digest(work/'missing'/'input.f32')
        used={'train':set(),'validation':set()}
        for k in PANELS:
            clips=data(work,k)
            drafts=check(work,k,clips)
            obs=info['source'][k]
            assert fingerprint(clips)==obs['annotations'] and fingerprint(drafts)==obs['drafts']
            trace=work/'likelihood'/(k+'.json')
            assert digest(trace)==obs['trace']
            t=load(trace)
            assert t['key']==feature_key(work,k,info['reader'],info['activity'])
            assert t['hash']==digest(trace.with_suffix('.fp16'))
            for c in clips:
                assert h(c['expected']) not in targets and c['sha256'] in verified_pcm
                used[c['split']].add(c['sha256'])
        assert not used['train']&used['validation']
        for z in learners:
            reg=z/'registry.json'
            check0=load(reg)
            meta=load(z/'train.json')
            assert meta['kind']=='absence' and digest(z/'absence.safetensors')==meta['weights']
            assert digest(path)==meta['source']==check0['source'] and meta['registry']==digest(reg)
            assert {k:set(v) for k,v in check0['trainPCM'].items()}==used
            assert check0['trace']==info['source'] and check0['days']==info['days']
            checks[z.name]=dict(sha256=digest(reg),weights=meta['weights'],selected=meta['selected'],
                    trainingHashes=len(used['train']),validationHashes=len(used['validation']),
                    trainingOverlap=0,validationOverlap=0,source=digest(path))
    detectors=sorted(d for d in work.glob('junction*') if (d/'train.json').is_file())
    if detectors:
        from junctiondata19 import PANEL,observations_meta
        from rankviews19 import observations
        from sequences19 import CONFIG as policy
        info=load(work/'junction/data.json')
        assert info['hash']==digest(work/'junction/data.fp16')
        src=info['sources']
        assert src==observations_meta(work,parent,src['reader'],src['activity'])
        clips=data(work,PANEL)
        views=list(observations(work,PANEL))
        assert len(views)==len(clips)
        used={k:set() for k in ('train','validation')}
        for n,split,i,j,sha in info['records']:
            c=clips[i]
            assert c['split']==split and c['sha256']==sha and sha in verified_pcm
            assert h(c['expected']) not in targets and n==len(letters(views[i][0][j]))+1
            assert split=='train' or not j
            used[split].add(sha)
        assert not used['train']&used['validation']
        assert not set(info['days']['train'])&set(info['days']['validation'])
        for d in detectors:
            model=load(d/'train.json')
            reg=load(d/'registry.json')
            assert model['config']==policy and model['kind']=='junction'
            assert model['registry']==digest(d/'registry.json') and reg['trace']==src
            assert reg['source']==model['source']==digest(work/'junction/data.json')
            assert {k:set(v) for k,v in reg['trainPCM'].items()}==used
            assert reg['implementation']==[digest(ROOT/file) for file in ('junctiontrain19.py','sequences19.py')]
            assert model['weights']==digest(d/'junction.safetensors')
            checks[d.name]=dict(sha256=model['registry'],weights=model['weights'],selected=model['selected'],
                                trainingOverlap=0,validationOverlap=0,source=model['source'],
                                trainingHashes=len(used['train']),validationHashes=len(used['validation']))
    # A ranking example may use another view of a training utterance.
    # Check the actual view, labels, speakers and source audio in addition
    # to the checkpoint metadata. Partial experiments are never publishable.
    rankings=sorted(d for d in work.glob('choice*') if d.is_dir() and (d/'train.json').is_file())
    if rankings:
        from choicedata19 import samples,TRAINING
        from preference19 import CONFIG
        for d in rankings:
            meta=load(d/'train.json')
            cfg=meta['training']
            assert not cfg['partial'] and list(TRAINING)==cfg['panels'] and meta['config']==CONFIG
            assert digest(d/'choice.safetensors')==meta['weights']
            assert digest(d/'registry.json')==meta['registry']
            assert digest(ROOT/'ranktrain19.py')==meta['train']
            _,rows,expected=samples(work,parent,cfg['reader'],cfg['panels'])
            reg=load(d/'registry.json')
            assert reg==expected
            stamp={}
            for split in ('train','validation'):
                refs=set(reg['labels'][split])
                waves=set(reg['pcm'][split])
                assert not refs&targets and waves<=verified_pcm
                group=rows[:,1]==int(split=='validation')
                if split=='train' and cfg['primaryOnly']:
                    group&=rows[:,2]==0
                n=meta['counts'][split]
                assert int(group.sum())==n['n'] and len(waves)==n['pcm']
                stamp[split]=dict(pcm=len(waves),alternates=n['n'],labels=len(refs))
            checks[d.name]=dict(sha256=meta['registry'],weights=meta['weights'],selected=meta['selected'],
                                split=stamp,trainingOverlap=0,validationOverlap=0,
                                trainingHashes=len(reg['labels']['train']),
                                validationHashes=len(reg['labels']['validation']))
    return checks


def disjoint(work,parent):
    # Hash targets and prompts separately from the PCM itself. Do not count
    # the two channels of the same utterance as different reference texts.
    people={}
    pcm=set()
    meta={}
    for split in PAIRS:
        pairs(work,split)
    for tag in TRAIN+CALIBRATE+CONFIRM+extra_panels(work)+list(SIMULTANEOUS.values()):
        rows=data(work,tag)
        labels=[h(z['expected']) for z in rows]
        waves=[z['sha256'] for z in rows]
        assert not pcm.intersection(waves) and len(set(waves))==len(waves),tag
        pcm.update(waves)
        is_far=tag in {v[1] for v in PAIRS.values()}
        if tag not in TRAIN and not is_far:
            assert len(set(labels))==len(labels)
            people[tag]=set(labels)
        if is_far:
            assert people[tag.replace('array','head')]==set(labels)
        duration=sum(len(raw(work,z)) for z in rows)/32000.
        meta[tag]=dict(n=len(rows),pcm=fingerprint(waves),references=fingerprint(labels),
                       seconds=round(duration,4),pairedChannel=is_far)
    # Additional supervised audio is not in the evaluation folder. Include
    # both its waveform and transcript hashes without exposing either one.
    blocked={h(z['expected']) for name in TRAIN+CALIBRATE+CONFIRM+extra_panels(work)+list(SIMULTANEOUS.values()) for z in data(work,name)}
    for name in ['aishelltrain','conference19']:
        pool=work/'extension'
        if not (pool/name/'manifest.json').is_file():
            continue
        rows=data(pool,name)
        labels=[h(z['expected']) for z in rows]
        waves=[z['sha256'] for z in rows]
        assert len(set(labels))==len(rows)==len(set(waves))
        assert not set(labels)&blocked and not set(waves)&pcm
        blocked.update(labels)
        pcm.update(waves)
        duration=sum(len(raw(pool,z)) for z in rows)/32000.
        meta['extension/'+name]=dict(n=len(rows),pcm=fingerprint(waves),references=fingerprint(labels),
            seconds=round(duration,4),pairedChannel=False,trainingOnly=True)
    if (work/'parallel19'/'manifest.json').exists():
        rows=data(work,'parallel19')
        waves=[r['sha256']for r in rows]
        targets=[h(r['expected'])for r in rows]
        assert len(set(waves))==len(rows)==len(set(targets))
        assert not set(waves)&pcm and not set(targets)&blocked
        summary=load(work/'parallel19'/'summary.json')
        assert summary['rows']==fingerprint(rows)
        train={v['day'] for v in rows if v['split']=='train'}
        val={v['day'] for v in rows if v['split']=='validation'}
        assert not train&val and sorted(val)==summary['validation']
        seconds=sum(len(raw(work,r))for r in rows)/32000.
        pcm.update(waves)
        meta['parallel19']=dict(n=len(rows),pcm=fingerprint(waves),references=fingerprint(targets),
             timestamps=summary['rows'],sessions=summary['sessions'],seconds=round(seconds,4),
             pairedChannel=False,trainingOnly=True)
    written={}
    for key in ['blind19','layers19','converse19','breaks19',*PRIOR,'confirm19']:
        rows=tests(parent,key)
        people[key]={h(r[k]) for r in rows for k in ('input','expected')}
        written[key]=dict(n=len(rows),hashes=len(people[key]),content=fingerprint(rows))
        if key.endswith('19'):
            lock=load(work/'written'/(key+'.lock.json'))
            assert digest(ROOT/(key+'.json'))==lock['task'] and lock['content']==written[key]['content']
    # Disjoint by time in the same meeting as well as by PCM and text.
    from collections import defaultdict
    from concurrent19 import GUARD
    occupied=defaultdict(list)
    for name in [*sum(map(list,PAIRS.values()),[]),*LONG.values(),*extra_panels(work)]:
        for row in data(work,name):
            pad=GUARD+abs(row.get('shift',0))
            occupied[row['session']].append((row['start']-pad,row['stop']+pad))
    # Verify extra headset sessions against all previously selected
    # intervals, including other microphones from the same session.
    from pauseclip19 import check as check_headset
    for name in extra_panels(work):
        if name=='restart19':
            continue
        meta[name].update(check_headset(work,name),disjointTimes=True)
        for r in data(work,name):
            occurrences=sum(1 for lo,hi in occupied[r['session']]
                            if r['start']<hi and r['stop']>lo)
            assert occurrences==1,(name,r['code'])
    for split,name in SIMULTANEOUS.items():
        items=data(work,name)
        for row in items:
            a,b=row['start']+row['shift'],row['stop']+row['shift']
            taken=occupied[row['session']]
            assert not any(a<d and b>c for c,d in taken)
            assert row['expected']==''.join(z['text'] for z in row['turns'])
            assert row['part']=='ali-'+split
            source=work/row['part']/row['file']
            with source.open('rb') as stream:
                stream.seek(2*a)
                assert stream.read(2*(b-a))==raw(work,row)
            taken.append((a,b))
        meta[name].update(disjointTimes=True,timing=fingerprint([z['turns']for z in items]))
    from reach19 import cases
    for name in ('reach19','ordercheck19'):
        items=cases(name=='ordercheck19')
        both={h(r['context']+r[k]) for r in items for k in ('draft','target')}
        separate={h(r[k]) for r in items for k in ('draft','target')}
        people[name]=both|separate
        written[name]=dict(n=len(items),hashes=len(people[name]),content=fingerprint(items))
    for tag,values in people.items():
        for other,refs in people.items():
            if other>=tag:
                continue
            # Historical test suites may reuse a previous control. No such
            # exception is permitted for a new recording or new text suite.
            if tag in PRIOR and other in PRIOR:
                continue
            assert not values&refs,(tag,other,len(values&refs))
    checks={}
    targets=set.union(*people.values())
    readers=[z.name for z in sorted(work.glob('dual*')) if (z/'train.json').is_file() and (z/'registry.json').is_file()]
    if (work/'clean6'/'train.json').exists():
        readers.append('clean6')
    assert 'dual5' in readers
    readers.extend(z.name for z in sorted(work.glob('poly*'))
                   if (z/'train.json').is_file() and (z/'speaker.safetensors').is_file())
    for name in REGISTRIES+['round5/text-revision','round6/text-revision','round7/text-revision','linked/text-context']+readers:
        folder=work/name
        reg=folder/'registry.json'
        if not reg.is_file() and name in ('dual6','round6/text-revision','linked/text-context'):
            continue
        phase=load(reg)
        manifest=load(folder/('manifest.json' if 'text-' in name else 'train.json'))
        assert digest(reg)==manifest['register' if 'text-' in name else 'registry']
        if name.startswith('poly'):
            assert manifest['targets']==meta['parallel19']['timestamps']
            assert digest(folder/'speaker.safetensors')==manifest['weights']
        train=set(phase['train'])
        valid=set(phase['valid' if 'valid' in phase else 'validation'])
        assert not train&valid and not (train|valid)&targets,name
        checks[name]=dict(trainingHashes=len(train),validationHashes=len(valid),sha256=digest(reg),
                          trainingOverlap=0,validationOverlap=0)
    checks.update(check_extensions(work,parent,targets,pcm))
    synthetic={}
    prompts=plan(SimpleNamespace(work=work,parent=parent))
    assert prompts==load(work/'synthesis'/'schedule.json')
    tts=set()
    for tag,source in PARTS.items():
        rows=data(work,tag)
        jobs=[r for r in prompts if r['id'].startswith(tag+'-')]
        for row,entry in zip(rows,jobs,strict=True):
            assert row['code']==entry['id'] and row['speaker']==entry['voice'] and row['rate']==entry['rate']
            assert row['expected']==entry['prompt'] and h(row['expected']) in people[source]
            assert row['sha256'] not in tts|pcm
            tts.add(row['sha256'])
        synthetic[tag]=dict(n=len(rows),source=source,pcm=fingerprint([z['sha256'] for z in rows]),
                            seconds=round(sum(len(raw(work,z)) for z in rows)/32000.,4),
                            schedule=fingerprint(jobs),reusesText=True)
    return dict(audio=meta,text=written,registries=checks,synthetic=synthetic,syntheticPcm=len(tts),
                normalized='NFKC + casefold + word characters excluding underscore',
                uniquePcm=len(pcm),identicalPcmAcrossPanels=0,identicalNewReferences=0,
                pairedSameReference=True,commonSpeakersPossible=True)


def controls(work,parent):
    long_panels = list(LONG.values()) + [k for k in ('flowdev','flow19') if k in extra_panels(work)]
    result={}
    old=load(parent/'corpus18.json')
    baseline=load(parent/'model'/'generator.json')['checkpoint']
    for name in CALIBRATE+CONFIRM+extra_panels(work)+list(PARTS)+list(SIMULTANEOUS.values()):
        if name in long_panels:
            continue
        packet=load_run(work,name,'whole')
        heard=[r['heard'] for r in packet['rows']]
        key=dict(audio=packet['source'],observations=fingerprint(heard),inputs=fingerprint([r[0] for r in heard]))
        outputs={}
        for label in ('1.8','4B'):
            path=work/'baseline'/(name+'-'+label+'.json')
            if not path.exists() and name not in ['archive',*PARTS,*extra_panels(work),*SIMULTANEOUS.values(),*NEW,'pause19',*RESERVE,*sum(map(list,PAIRS.values()),[])]:
                continue
            obj=load(path)
            assert all(obj['key'][k]==v for k,v in key.items())
            assert obj['key']['version']==label and len(obj['results'])==len(heard)
            assert fingerprint([r['text'] for r in obj['results']])==obj['outputs']
            outputs[label]=obj['outputs']
            if label=='4B':
                assert obj['model']==old['sayit']
                capped=[i for i,z in enumerate(obj['results']) if z.get('capped')]
                assert capped==obj.get('capped',[])
                if capped:
                    assert obj['key']['script']==digest(ROOT/'bounded19.py')
                    assert all(obj['results'][i]['text']==heard[i][0] for i in capped)
                    outputs['4B-capped']=len(capped)
            else:
                assert obj['model']['checkpoint']==baseline
                if name in [*PARTS,*extra_panels(work)]:
                    preview=load(work/'oral'/'prior'/(name+'.json'))
                    assert preview['audio']==key['audio'] and preview['source']==outputs[label]
                    assert preview['prompt']==key['inputs'] and preview['checkpoint']==baseline
                    assert len(heard)==len(preview['items']) and preview['outputs']==fingerprint(preview['items'])
                    outputs['1.8-preview']=preview['outputs']
        if name=='archive':
            assert old['inputs']==key['inputs'] and old['control']==outputs['4B']
        result[name]=dict(**key,outputs=outputs)
    from talkbench19 import read,inputs
    from reach19 import cases
    for name in [*long_panels,'blind19','layers19','converse19','breaks19','confirm19',*PRIOR,'reach19','ordercheck19']:
        outputs={}
        if name in long_panels:
            document,segments=read(SimpleNamespace(work=work),name)
            strings=inputs(segments)
            source=document['hash']
        elif name in ('reach19','ordercheck19'):
            rows=cases(name=='ordercheck19')
            source=fingerprint(rows)
            strings=[r['context']+r['draft'] for r in rows]
        else:
            rows=tests(parent,name)
            strings=[r['input'] for r in rows]
            source=fingerprint(rows)
        for label in ('1.8','4B'):
            if name in long_panels:
                obj=load(work/'talk'/'prior'/(name+'-'+label+'.json'))
                assert obj['version']==label and obj['name']==name
            elif name in ('reach19','ordercheck19'):
                obj=load(work/('ordinals' if name=='ordercheck19' else 'distant')/'prior'/(label+'.json'))
            else:
                obj=load(work/'written'/'previous'/(name+'-'+label+'.json'))
            assert obj.get('data',obj.get('source'))==source
            assert obj.get('inputs',fingerprint(strings))==fingerprint(strings)
            assert fingerprint(obj['results'])==obj['outputs'] and len(obj['results'])==len(strings)
            meta=obj.get('meta',obj.get('info'))
            if label=='4B':
                assert meta==old['sayit']
            else:
                assert meta.get('model',meta.get('checkpoint'))==baseline
            outputs[label]=obj['outputs']
        result[name]=dict(source=source,inputs=fingerprint(strings),outputs=outputs)
    # The block experiment reuses the exact PCM of a subset. Do not
    # inflate the independent clip count. Also verify the actual chunks.
    import chunks19 as chunks
    from blockbench19 import proof,checked
    selected=set()
    for split in chunks.GROUPS:
        src=proof(work,split)
        book=chunks.freeze(work,split)
        inputs=chunks.load_drafts(work,split)
        outputs={}
        utterances={k:data(work,k) for k in chunks.GROUPS[split]}
        for row,info in zip(book['rows'],inputs['rows'],strict=True):
            wav=raw(work,utterances[row['panel']][row['id']])
            assert row['pcm'] not in selected
            selected.add(row['pcm'])
            assert info['sizes']==[len(b)//2 for b in chunks.blocks(wav)]
        for label in ('1.8','4B'):
            control=checked(work/'blocks'/(split+'-'+label+'.json'),src)
            assert len(control['rows'])==src['n']
            if label=='1.8':
                assert control['meta']['model']==baseline
                assert control['meta']['files']==digest(parent/'audio18.py')
                assert control['meta']['delivery']==digest(parent/'delivery18.py')
            else:
                assert control['meta']==old['sayit']
            outputs[label]=control['outputs']
        result[split]=dict(source=src,outputs=outputs,
                           inputs=fingerprint([i['draft'] for i in inputs['rows']]),
                           reusesPcm=True)
    return result


def freeze(args):
    parent_files(args.parent)
    base=disjoint(args.work,args.parent)
    doc=dict(data=base,controls=controls(args.work,args.parent),
             calibration=CALIBRATE+['blind19','layers19','converse19','breaks19','reach19','ordercheck19','crosscheck19',*PRIOR],
             confirmation=CONFIRM+['confirm19'],additionalStress=extra_panels(args.work),
             simultaneous=SIMULTANEOUS,
             repeatedAudio={'blocks-dev':'calibration','blocks-test':'confirmation'},
             synthetic={name:source for name,source in PARTS.items()},
             hypothesis='Same first ASR decode. Default faithful transcript. No label or gap hint.',
             primary='paired aggregate character error and damage of correct drafts',
             secondary='exact consecutive Han spans, corroboration, term preservation, intent and retired clause')
    if args.model:
        root=args.model.resolve(strict=True)
        config=load(root/'model'/'generator.json')
        assert config['version']=='1.9' and sum(config['sizes'].values())==244927404
        for k,sha in config['files'].items():
            assert digest(root/'model'/k)==sha
        binaries={k:digest(root/k) for k in ('MORAI-Polish.exe','MORAI-Polish.cmd','verify19.py')}
        doc['policy']=dict(model=config['checkpoint'],files=runtime(root),launchers=binaries,
                           adapter=digest(root/'local.py'),window=digest(root/'Preview.cs'),
                           evaluators={name:digest(ROOT/(name+'.py')) for name in
                             ['bench19','score19','baseline19','bounded19','voice19','pairscore19','talkbench19','cuts19',
                              'written19','reach19','record19','compare_written19','compare_cuts19','matched4b19','chunks19',
                              'blockbench19','speed19','concurrent19','localization19','sidebench19','ordercheck19','flow19','retention19','integrity19',
                              'crosscheck19','contextpairs19','boundary19','repeatcheck19','realintent19','specific19','listening19']})
    if args.output.exists():
        assert load(args.output)==doc,'Existing lock differs from runtime or data'
    else:
        save(args.output,doc)
    print('ok',len(doc['data']['registries']),base['uniquePcm'],digest(args.output),flush=True)


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('Assertions required')
    p=argparse.ArgumentParser()
    for key in ('work','parent','output'):
        p.add_argument(key,type=Path)
    p.add_argument('--model',type=Path)
    freeze(p.parse_args())

