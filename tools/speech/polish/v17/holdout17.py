"""Independent stress replay after fixing the optional recapture policy.

Each shard is a separate invocation of the original session17 pipeline to
keep its decoder, PCM transforms and loss pattern unchanged.
"""
from pathlib import Path
from types import SimpleNamespace
import sys

from bench17 import (PANELS, collect_control, digest, evidence_id, fingerprint,
                     letters, load_model, pcm_for, predict, read)
from score17 import overlap, paired, save, summaries


def select(work,out):
    from corpus17 import (candidates,manifest,training,sample,pcm,pq,SEED)
    paths,rows=candidates(work)
    previous=[r for name in PANELS for r in manifest(work,name)]
    blocked={r['sha256'] for r in previous+manifest(work,'actual15')}
    speakers={r['speaker'] for r in manifest(work,'actual15')}
    selected=sample(rows,previous,training(work),{'对话短句':96},SEED+283)
    root=work/'holdout'
    for i in range(4):
        (root/str(i)/'session17').mkdir(exist_ok=True,parents=True)
    for prefix,source in paths.items():
        pool=[(i,r) for i,r in enumerate(selected) if r['part']==prefix]
        if not pool:
            continue
        data=pq.read_table(source,columns=['audio'])
        for i,r in pool:
            dest=root/str(i//24)/'session17'/(r['code']+'.pcm')
            r['sha256']=pcm(data.slice(r['num'],1).to_pylist()[0],dest)
            assert r['sha256'] not in blocked and r['speaker'] not in speakers
            blocked.add(r['sha256'])
        del data
    for i in range(4):
        save(root/str(i)/'session17'/'manifest.json',selected[24*i:24*i+24])
    lock=dict(samples=fingerprint([(r['code'],r['sha256'],r['expected']) for r in selected]),
              policy=digest(out/'recapture17.py'),decoder=digest(Path(__file__).with_name('evidence17.mjs')),
              checkpoint=read(out/'training.json')['sha256'])
    assert lock['policy']==read(out/'dropout17.json')['extension']
    if (root/'lock.json').exists():
        assert read(root/'lock.json')==lock
    save(root/'lock.json',lock)
    print(lock,flush=True)


def evaluate(work,out,old,binpath,say):
    root=work/'holdout'
    lock=read(root/'lock.json')
    assert lock['decoder']==digest(Path(__file__).with_name('evidence17.mjs'))
    assert lock['policy']==digest(out/'recapture17.py')==read(out/'dropout17.json')['extension']
    assert lock['checkpoint']==read(out/'training.json')['sha256']
    rows,events,ids=[],[],[]
    for i in range(4):
        folder=root/str(i)/'session17'
        items,ev=read(folder/'manifest.json'),read(folder/'evidence.json')
        assert len(items)==len(ev)==24
        for j,(r,e) in enumerate(zip(items,ev,strict=True)):
            assert j==e['i'] and e['sha']==r['sha256']
            ids.append((r['code'],r['sha256'],r['expected']))
            events.append((pcm_for(folder,r,e),e))
            x=e['truncated']['text']
            rows.append(dict(input=x,expected=r['expected'],condition=e['truncated']['condition'],output={'asr':x},ms={}))
    assert fingerprint(ids)==lock['samples']
    registry=read(work/'pairs17-hashes.json')
    checks={k:overlap({'loss':rows},set(vals))['loss'] for k,vals in registry.items()}
    assert not any(v['references'] for v in checks.values())
    prompts={str(i):r['input'] for i,r in enumerate(rows)}
    control,worker=collect_control(SimpleNamespace(root=binpath,sayit=say),prompts)
    for i,r in enumerate(rows):
        r['output']['4B']=control[str(i)]['text'] if prompts[str(i)].strip() else ''
    workers={'4B':worker}
    # Keep editor module imports isolated from 1.6. Its published Python
    # modules can carry global state, even when their filenames are shared.
    import subprocess
    for version,dest in [('1.6',old),('1.7',out)]:
        runner="import sys,runpy;sys.path[:0]="+repr(sys.path)+";sys.argv=sys.argv[1:];runpy.run_path(sys.argv[0],run_name='__main__')"
        subprocess.run([sys.executable,'-B','-X','utf8','-c',runner,__file__,str(work),str(dest),version],check=True)
        saved=read(root/(version+'.json'))
        workers[version]=saved['worker']
        assert saved['evidence']==evidence_id([e for _,e in events])
        for r,t in zip(rows,saved['results'],strict=True):
            r['output'].update(t)
    for k,meta in workers.items():
        prior=read(out/'scores17.json')['models'][k]
        assert all(prior[key]==v for key,v in meta.items() if key!='loadMs')
    result=dict(lock=lock,workers=workers,evidence=evidence_id([e for _,e in events]),
                seconds=sum(len(pcm) for pcm,_ in events)/32000,overlap=checks,
                summary=summaries(rows),paired=paired(rows,'additional','1.7+marked'))
    save(out/'holdout17.json',result)
    print(result['summary'])


def replay(work,dest,version):
    editor,worker=load_model(SimpleNamespace(root=dest,version=version))
    if version=='1.7':
        sys.path.insert(0,str(dest.resolve()))
        import recapture17
        assert digest(Path(recapture17.__file__))==read(work/'holdout'/'lock.json')['policy']
    root=work/'holdout'
    results,events=[],[]
    for i in range(4):
        folder=root/str(i)/'session17'
        for r,e in zip(read(folder/'manifest.json'),read(folder/'evidence.json'),strict=True):
            pcm=pcm_for(folder,r,e)
            events.append(e)
            x=e['truncated']['text']
            texts={version+suffix:predict(editor,x,'loss'+suffix,pcm,e)[0]['text'] for suffix in ('','+audio','+marked')}
            if version=='1.7':
                part=dict(start=0,end=e['end'],text=x,loss=e['truncated']['condition'],truncated=True)
                final,stats=recapture17.analyze(editor,x,part,pcm,e['views'])
                assert not any(v for k,v in stats.items() if k.lower().endswith('fallback'))
                assert stats.get('recaptured') or final==texts['1.7+marked']
                texts['additional']=final
            results.append(texts)
    save(root/(version+'.json'),dict(worker=worker,evidence=evidence_id(events),results=results))


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('Run with checks enabled')
    w,o=map(Path,sys.argv[1:3])
    mode=sys.argv[3]
    if mode=='select':
        select(w,o)
    elif mode=='score':
        evaluate(w,o,*map(Path,sys.argv[4:7]))
    elif mode in ('1.6','1.7'):
        replay(w,o,mode)
    else:
        raise ValueError(mode)
