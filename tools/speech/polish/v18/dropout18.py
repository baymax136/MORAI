"""Offline dropout evaluation. Only aggregates leave the scratch tree.

Run each stage in its own clean interpreter. See v17/REPRODUCE.md for the
shared Python runtime and speech module search path. No text reference goes
to ASR or to editing. The recovery stage sees no synthetic offset or size.

After corpus18.py prepare, use these stages in separate processes:
  python dropout18.py STAGE SPLIT WORK OUT RELEASE_17 SAYIT_BIN SAYIT_MODELS
  small legacy                         # original v17 0.6B evidence
  large legacy, large fresh            # 1.7B raw / interrupted / perturbations
  control legacy, control fresh        # same text, both intact and damaged
  old legacy, old fresh                # original published 1.7 policies
  current legacy                       # all panels with frozen 1.8
  report legacy                        # integrity checks and aggregate export
"""
import argparse
from collections import Counter,defaultdict
from contextlib import contextmanager
from hashlib import sha256
import json
import os
from pathlib import Path
import subprocess
import sys
from time import perf_counter,sleep
from types import SimpleNamespace

import numpy as np
from bench17 import (collect_control, digest, evidence_id, fingerprint,
                     load_model, pcm_for, predict, read)
import audio18 as audio

HERE=Path(__file__).resolve().parent
DECODER=HERE.parent/'v17/evidence17.mjs'


def save(file,obj):
    stage=file.with_suffix('.pending')
    stage.write_text(json.dumps(obj,ensure_ascii=False,allow_nan=False,indent=1),'utf8')
    stage.replace(file)


def items(args,split):
    work=args.work
    rows=[]
    if split=='legacy':
        for shard in range(4):
            name=f'holdout/{shard}/session17'
            part=read(work/name/'manifest.json')
            assert len(part)==24
            rows.extend((name,r) for r in part)
        identity=fingerprint([(r['code'],r['sha256'],r['expected']) for _,r in rows])
        assert identity==read(args.old/'holdout17.json')['lock']['samples']
    elif split=='fresh':
        bank=defaultdict(list)
        panels={name:read(work/name/'manifest.json') for name in ('session19','aishell19')}
        freeze={k:[(r['code'],r['sha256'],r['original'],r['expected']) for r in p] for k,p in panels.items()}
        assert fingerprint(freeze)=='d8f3a29bcca00d3f31b09950ca12fb4f463f1fe30b4a06819a24cbd7ce927b49'
        for row in panels['aishell19']:
            bank[row['speaker']].append(row)
        # Deterministic round robin over speakers before any ASR runs.
        asc=panels['session19']
        assert len(asc)==36 and len(bank)==20
        rows=[('session19',r) for r in asc[:48]]
        for group in zip(*[bank[k] for k in sorted(bank)],strict=True):
            rows.extend(('aishell19',r) for r in group)
        rows=rows[:96]
    else:
        raise ValueError(split)
    assert len(rows)==len(set(r['sha256'] for _,r in rows))==96
    result=[]
    for panel,r in rows:
        assert Path(r['code']).name==r['code']
        raw=(work/panel/(r['code']+'.pcm')).read_bytes()
        assert sha256(raw).hexdigest()==r['sha256']
        result.append((panel,r,audio.checked(raw)))
    return result


def stress(raw,i):
    """Mirror v17/evidence17.mjs frame arithmetic on exact int16 PCM."""
    step=320
    signal=np.frombuffer(raw,dtype='<i2')
    frames=signal[:len(signal)//step*step].reshape(-1,step).astype(np.float64)/32768
    level=(frames**2).mean(1)
    active=np.flatnonzero(level>max(3e-6,level.max()*.012))
    if len(active)<10:
        raise ValueError('Too little speech')
    frames=min(int(len(active)*.48),[23,36,48,64,80][(i>>1)%5])
    if i%2:
        start=max(12,int(active[-1])+1-frames)
        return raw[:start*step*2],dict(condition='tail',gap=frames*20)
    pivot=int(active[int(len(active)*(.36+(i%7)*.04))])
    start=max(5,pivot-frames//2)
    x=signal.copy()
    x[start*step:(start+frames)*step]=0
    return x.tobytes(),dict(condition='internal',gap=frames*20)


def legacy_asr(args):
    """Independent original 0.6B replay. Stage only hashed, anonymous PCM."""
    src=items(args,'legacy')
    baseline=read(args.old/'holdout17.json')
    assert digest(DECODER)==baseline['lock']['decoder']
    events=[]
    for i in range(4):
        stage=args.cache/'small'/str(i)
        folder=stage/'session17'
        folder.mkdir(parents=True,exist_ok=True)
        manifest=[]
        subset=src[i*24:i*24+24]
        for panel,r,raw in subset:
            name=r['code']+'.pcm'
            if not (folder/name).exists():
                os.link(args.work/panel/name,folder/name)
            assert digest(folder/name)==r['sha256']
            manifest.append(dict(code=r['code'],sha256=r['sha256']))
        save(folder/'manifest.json',manifest)
        subprocess.run(['node',str(DECODER),str(stage),'session17'],check=True)
        group=read(folder/'evidence.json')
        for j,((_,r,raw),e) in enumerate(zip(subset,group,strict=True)):
            assert e['sha']==r['sha256'] and e['i']==j and raw==pcm_for(folder,r,e)
            assert all(e['truncated'][k]==v for k,v in stress(raw,j)[1].items())
        events.extend(group)
    assert evidence_id(events)==baseline['evidence']
    save(args.cache/'legacy-small.json',dict(events=events,identity=evidence_id(events)))
    print('Original 0.6B evidence replicated',evidence_id(events))


def event(raw,idx,recognizer):
    broken,meta=stress(raw,idx%24)
    meta['text']=recognizer.decode(broken)
    packet=audio.review(recognizer,raw)
    item=dict(i=0,id=sha256(f'v13:0:{len(raw)//2}:'.encode()+raw).hexdigest(),heard=packet['heard'][1:])
    return dict(i=idx,sha=sha256(raw).hexdigest(),end=len(raw)/32,
                truncated=meta,views={'acoustic':[item]},packet=packet)


def large_asr(args):
    src=items(args,args.split)
    with audio.Recognizer(args.bin,args.sayit) as recognizer:
        assert 'vulkan' in recognizer.backend.lower()
        start=perf_counter()
        events=[]
        for i,(_,_,raw) in enumerate(src):
            events.append(event(raw,i,recognizer))
            if (i+1)%8==0:
                print(args.split,i+1,round(perf_counter()-start,2),flush=True)
        info=dict(model=audio.WEIGHTS,library=audio.LIBRARY,backend=recognizer.backend)
    save(args.cache/(args.split+'-large.json'),dict(events=events,identity=fingerprint(events),worker=info))


@contextmanager
def reservation(work):
    lock=work/'gpu-4B.lock'
    while True:
        try:
            lock.mkdir()
            break
        except FileExistsError:
            sleep(2)
    try:
        yield
    finally:
        lock.rmdir()


def records(args):
    src=items(args,args.split)
    name=args.split+'-large'
    data=read(args.cache/(name+'.json'))
    assert fingerprint(data['events'])==data['identity']
    assert data['worker']['model']==audio.WEIGHTS and data['worker']['library']==audio.LIBRARY
    for i,((_,r,raw),e) in enumerate(zip(src,data['events'],strict=True)):
        assert e['sha']==r['sha256'] and e['i']==i and e['end']==len(raw)/32
        assert e['packet']['id']==audio.signature(raw)
        assert e['views']['acoustic'][0]['heard']==e['packet']['heard'][1:]
        assert len(e['packet']['heard'])==3 and all(type(x)==str for x in e['packet']['heard'])
        assert all(e['truncated'][k]==v for k,v in stress(raw,i%24)[1].items())
    return src,data


def save_run(args,label,identity,rows,worker):
    save(args.cache/f'{args.split}-{label}.json',dict(identity=identity,worker=worker,rows=rows))


def control(args):
    src,data=records(args)
    jobs={}
    for i,e in enumerate(data['events']):
        jobs[str(i)]=e['truncated']['text']
        jobs['clear/'+str(i)]=e['packet']['heard'][0]
    with reservation(args.work):
        print('4B start',args.split,flush=True)
        outs,meta=collect_control(SimpleNamespace(root=args.bin,sayit=args.sayit),jobs)
    assert meta['gpu']
    results=[]
    for i in range(len(src)):
        results.append({label:outs.get(key,dict(text='',ms=None)) for label,key in
                        [('4B',str(i)),('4B+clear','clear/'+str(i))]})
    save_run(args,'4B',data['identity'],results,meta)
    print('4B done',args.split,flush=True)


def old_review(args):
    editor,meta=load_model(SimpleNamespace(version='1.7',root=args.old))
    sys.path.insert(0,str(args.old.resolve()))
    import recapture17
    history=read(args.old/'holdout17.json')
    assert digest(Path(recapture17.__file__))==history['lock']['policy']
    assert all(history['workers']['1.7'][k]==v for k,v in meta.items() if k!='loadMs')
    src,data=records(args)
    def infer(events):
        results=[]
        for (_,r,raw),e in zip(src,events,strict=True):
            assert r['sha256']==e['sha']
            x=e['truncated']['text']
            row={'1.7'+suffix:predict(editor,x,'loss'+suffix,raw,e)[0] for suffix in ('','+audio','+marked')}
            part=dict(start=0,end=e['end'],text=x,loss=e['truncated']['condition'],truncated=True)
            out,stats=recapture17.analyze(editor,x,part,raw,e['views'])
            assert not any(v for k,v in stats.items() if k.lower().endswith('fallback'))
            row['1.7+recapture']=dict(text=out)
            results.append(row)
        return results
    save_run(args,'old',data['identity'],infer(data['events']),meta)
    if args.split=='legacy':
        small=read(args.cache/'legacy-small.json')
        assert evidence_id(small['events'])==history['evidence']==small['identity']
        save_run(args,'old-small',small['identity'],infer(small['events']),meta)
    print('1.7 done',args.split,flush=True)


def engine(args):
    sys.path[:0]=[str(args.root),str(args.root/'model')]
    import polish18
    assert Path(polish18.__file__).resolve().parent==args.root.resolve()
    meta=dict(policy=digest(args.root/'audio18.py'),engine=digest(args.root/'polish18.py'),
              context=digest(args.root/'model/context18.py'),judge=digest(args.root/'model/judge18.py'))
    assert meta['policy']==digest(Path(audio.__file__))=='a8f77f03d55068f6d9c31c157d9b72ffbb2c681297d9ddf8e0b8c1536535ef91'
    assert meta['engine']=='bee9ef2eecc7280d55083105a5747507e822d3ee151b35112fc4665830fbf526'
    editor=polish18.Editor(args.root/'model',threads=4,backend='cuda')
    editor.warm()
    editor.semantic.load()
    editor.analyze('这是一次本地录音复听。')
    assert editor.semantic.provider.device=='cuda'
    meta.update(checkpoint=editor.config['checkpoint'],gpu=editor.semantic.provider.name)
    return editor,meta


def current(args):
    editor,meta=engine(args)
    for args.split in ('legacy','fresh'):
        src,data=records(args)
        runs=[('release',data)]
        if args.split=='legacy':
            small=read(args.cache/'legacy-small.json')
            assert evidence_id(small['events'])==small['identity']==read(args.old/'holdout17.json')['evidence']
            runs.append(('release-small',small))
        for name,run in runs:
            results=[]
            for (_,r,raw),ev,event in zip(src,run['events'],data['events'],strict=True):
                assert ev['sha']==r['sha256']==event['sha']
                text,loss=ev['truncated']['text'],ev['truncated']['condition']
                packet=event['packet']
                clear=packet['heard'][0]
                def call(value,review=False,mark=None):
                    if review:
                        out,trace=audio.reconcile(editor,value,raw,packet,loss=mark)
                    else:
                        out,trace=editor.analyze(value)
                    assert not any(v and (k.lower().endswith('fallback') or k=='staleAudio')
                                   for k,v in trace.items())
                    fields=('review','accepted','added','multi','manual','tail')
                    return dict(text=out,trace={k:int(trace[k]) for k in fields if k in trace})
                line={'1.8':call(text),'1.8+auto':call(text,True),
                      '1.8+marked':call(text,True,loss),'1.8+clear':call(clear),
                      '1.8+clear-auto':call(clear,True)}
                if not audio.needs_review(text,raw):
                    assert line['1.8']==line['1.8+auto']
                if not audio.needs_review(clear,raw):
                    assert line['1.8+clear']==line['1.8+clear-auto']
                results.append(line)
            save_run(args,name,[run['identity'],data['identity']],results,meta)
            print(args.split,name,len(results),flush=True)


def forced(value,raw,packet,prediction):
    """Rerun the local full-review policy with exactly the measured fallback.

    Only editor.analyze(value) may be reused, never an edited hypothesis or
    the result on another turn. This ablation does not use the loss type.
    """
    class Cached:
        def analyze(self,x):
            assert x==value
            return prediction['text'],prediction['trace']
    out,trace=audio.reconcile(Cached(),value,raw,packet,full=True)
    assert not trace.get('staleAudio')
    return out,{k:v for k,v in trace.items() if type(v) in (int,bool)}


def evaluate(args):
    from score17 import summaries,paired
    history=read(args.old/'holdout17.json')
    report=dict(summary={},clean={},byLoss={},bySource={},paired={},trace={},inputs={},workers={},
                decoder=dict(name='Qwen3-ASR-1.7B-Q5_K_M',firstPass='damaged',
                             review=['original','0.963x','1.034x'],rate=16000,
                             intactAudio=True,locationsOrWidthsProvided=False),
                notes={
                    'legacy':'开发时可见的 1.7 留出组，96 段 ASCEND 对话。',
                    'fresh':'新组 36 段 ASCEND 对话及 60 段 AISHELL-1，来自本轮新录音的子集。',
                    'legacy06':'同一批旧录音的原 0.6B 中断稿和复听；1.8 复听仍用 1.7B。仅作旧测试复核。',
                    'clear':'原声单次识别，无人工删帧。各 +clear 使用该同稿。summary 以受损初稿为基线，clean 以原声首稿为基线。',
                    'marked':'只告知中间或末尾中断，不提供位置与长度。1.7 复听取两次轻变速转写，1.8 复听另取原速转写。三路均来自同一识别器和同一段完整录音。',
                    'auto':'不提供中断标记。若未触发，直接使用默认文字结果。full 与 1.7+audio 都是无标记逐句强制复听。full 遇到文字回退时复用同一句的默认 1.8 文字结果。',
                    'unit':'完整补回按受损识别稿与参考的连续删除区间计，长度至少二字；四字以上属于该集合。'})
    seen=set()
    for args.split in ('legacy','fresh'):
        src,data=records(args)
        assert not seen.intersection(r['sha256'] for _,r,_ in src)
        seen.update(r['sha256'] for _,r,_ in src)
        assert report['workers'].setdefault('ASR',data['worker'])==data['worker']
        control=read(args.cache/f'{args.split}-4B.json')
        assert control['identity']==data['identity']
        assert all(v==history['workers']['4B'][k] for k,v in control['worker'].items() if k!='loadMs')
        report['workers']['4B']={k:v for k,v in control['worker'].items() if k!='loadMs'}
        runs=[(args.split,'',data)]
        if args.split=='legacy':
            runs.append(('legacy06','-small',read(args.cache/'legacy-small.json')))
        for group,suffix,run in runs:
            old=read(args.cache/f'{args.split}-old{suffix}.json')
            new=read(args.cache/f'{args.split}-release{suffix}.json')
            assert new['identity']==[run['identity'],data['identity']] and old['identity']==run['identity']
            assert new['worker']['context']==digest(args.root/'model/context18.py')
            assert new['worker']['judge']==digest(args.root/'model/judge18.py')
            assert new['worker']['policy']==digest(args.root/'audio18.py')
            assert new['worker']['engine']==digest(args.root/'polish18.py')
            for label,cfg in [('1.7',old['worker']),('1.8',new['worker'])]:
                keys={k:v for k,v in cfg.items() if k!='loadMs'}
                assert report['workers'].setdefault(label,keys)==keys
            rows,clean,counts=[],[],defaultdict(Counter)
            for (panel,r,raw),e,original,older,newer,ctrl in zip(
                    src,run['events'],data['events'],old['rows'],new['rows'],control['rows'],strict=True):
                assert r['sha256']==e['sha']==original['sha']
                x=e['truncated']['text']
                full=original['packet']['heard'][0]
                outputs={'asr':x,**{k:v['text'] for k,v in older.items()},
                         **{k:v['text'] for k,v in newer.items()}}
                outputs['1.8+full'],stats=forced(x,raw,original['packet'],newer['1.8'])
                counts['1.8+full'].update(stats)
                if audio.needs_review(x,raw):
                    assert outputs['1.8+full']==outputs['1.8+auto']
                if not suffix:
                    outputs.update({'clear':full,**{k:v['text'] for k,v in ctrl.items()}})
                    clean.append(dict(input=full,expected=r['expected'],ms={},
                                      output={'asr':full,'4B':outputs['4B+clear'],
                                              '1.8':outputs['1.8+clear'],'1.8+auto':outputs['1.8+clear-auto']}))
                else:
                    for k in ('1.8+clear','1.8+clear-auto'):
                        outputs.pop(k)
                for k,v in newer.items():
                    if k in outputs:
                        counts[k].update(v['trace'])
                rows.append(dict(input=x,expected=r['expected'],condition=e['truncated']['condition'],
                                 panel=panel if not panel.startswith('holdout') else 'ASCEND',
                                 ms={},output=outputs))
            score=report['summary'][group]=summaries(rows)
            report['trace'][group]={k:dict(v) for k,v in counts.items()}
            report['byLoss'][group]={t:summaries([r for r in rows if r['condition']==t]) for t in ('internal','tail')}
            report['bySource'][group]={s:summaries([r for r in rows if r['panel']==s]) for s in sorted({r['panel'] for r in rows})}
            report['inputs'][group]=dict(n=len(src),seconds=sum(len(pcm) for _,_,pcm in src)/32000,
                    pcm=fingerprint([r['sha256'] for _,r,_ in src]),
                    inputs=fingerprint([r['input'] for r in rows]),evidence=run['identity'],
                    references=fingerprint([r['expected'] for r in rows]))
            if suffix:
                assert run['identity']==history['evidence']
                for k,ref in [('asr','asr'),('1.7+audio','1.7+audio'),('1.7+marked','1.7+marked'),('1.7+recapture','additional')]:
                    assert all(v==history['summary'][ref][m] for m,v in score[k].items())
            else:
                report['clean'][group]=summaries(clean)
            pairs=[('1.8+marked',v) for v in ('asr','1.7+marked','1.7+recapture','1.8+auto','4B','clear','4B+clear')]
            pairs.extend([('1.8','4B'),('1.8+auto','1.7+audio'),('1.8+full','1.7+audio'),('1.8+clear','4B+clear')])
            report['paired'][group]={a+' vs '+b:paired(rows,a,b) for a,b in pairs if a in score and b in score}
            for label,v in score.items():
                print(group,label,v['cer'],v['restored'],v['spans'],v['longRestored'],v['longSpans'],
                      v['falseInsertions'],v['better'],v['worse'],v['damage'])
    report['script']=digest(Path(__file__))
    save(args.root/'audio18.json',report)


def run():
    if not __debug__:
        raise RuntimeError('Enable integrity checks')
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('stage')
    p.add_argument('split',choices=['legacy','fresh'])
    for key in ('work','root','old','bin','sayit'):
        p.add_argument(key,type=Path)
    args=p.parse_args()
    args.cache=args.work/'audio18'
    args.cache.mkdir(exist_ok=True)
    if args.stage=='small':
        legacy_asr(args)
    elif args.stage=='large':
        large_asr(args)
    elif args.stage=='control':
        control(args)
    elif args.stage=='old':
        old_review(args)
    elif args.stage=='current':
        current(args)
    elif args.stage=='report':
        evaluate(args)
    else:
        raise ValueError(args.stage)


if __name__=='__main__':
    run()
