"""Direct development replay for mixed language interval detection.

A marker can only invite listening. Even a correct reconstruction by
inspection cannot pass as an accepted edit. Muting and caller controls
are evaluated at the public audio request entry point.
"""
import argparse,time
from pathlib import Path
from bench19 import start,Review,Features,observe,runtime
from field19 import raw,data,save,digest,fingerprint
from record19 import load_run

ACTIVE=[('freshweb19',918,54),('turnreserve19',649,71)]
PASSIVE=[('freshweb19',730),('freshweb19',106),('freshweb19',540),('hall19',1285),
         ('webcheck19',890),('turnreserve19',698),('archive',273)]
OFFSETS=(-85,0,85)


def run(a):
    import torch
    torch.cuda.set_per_process_memory_fraction(.47)
    e,api=start(a.root)
    from mixedreview19 import candidate,variant
    from relisten19 import mute
    from clockwave19 import milliseconds
    harmless='这个部分需要单独整理文件，今天下午我们再一起对一下。'
    assert not candidate(harmless)
    assert not candidate('请逐字记录OK，'+harmless)
    assert not candidate('我的密码是PA，'+harmless)
    assert not candidate('先对一下AB234567，'+harmless)
    assert not candidate('https://example.org/'+harmless)
    assert variant(harmless,5,{'一百':[12,11,10,8]})is None
    assert variant(harmless,6,{'需要':[12,11,10,8]})is None
    results=[]
    with api.Recognizer(a.models/'runtime-2.2.1',a.models) as net:
        recorder=Review(a.work,net,a.root)
        track=Features(a.work,a.root,e,a.models)
        for key,i,n in ACTIVE+[(k,j,None)for k,j in PASSIVE]:
            pcm=raw(a.work,data(a.work,key)[i])
            heard=load_run(a.work,key,'whole')['rows'][i]['heard']
            t=time.perf_counter()
            text,out,z=api.recognize(e,pcm,net)
            ms=round((time.perf_counter()-t)*1000)
            item=observe(e,api,recorder,track,pcm,heard[0],heard)
            alt=item['audit']
            flag=bool(z.get('mixedReview'))
            ok=flag==(n is not None)
            record=dict(panel=key,index=i,target=n is not None,asr=text==heard[0],marked=flag,
                        hash=api.signature(pcm),elapsed=ms,region=z.get('reviewMs'),
                        replay=bool(alt.get('mixedReview'))==flag and out==item['auto'])
            if n is not None:
                center=milliseconds(n)
                ok=bool(ok and out==text and z.get('manual') and api.tag(z)=='gap' and
                       z['reviewMs'][0]<center<z['reviewMs'][1] and
                       not any(z.get(k) for k in ('accepted','added','excerpt','listenFor','suggestion')))
                guards=[]
                for args in (dict(context='请逐字保留原话。'),dict(packet=dict(id='x',heard=heard))):
                    v,h=api.request(e,text,pcm,net,initial=text,**args)
                    guards.append(v==text and not h.get('mixedReview'))
                record['guards']=guards
                tested=[]
                for delta in OFFSETS:
                    silent=mute(pcm,center-260+delta,center+180+delta)
                    assert api.signature(silent)!=api.signature(pcm)
                    v,h=api.request(e,text,silent,net,initial=text)
                    tested.append(v==text and not h.get('mixedReview') and not h.get('accepted'))
                ok=ok and all(guards+tested)
                record['erased']=tested
            record['pass']=bool(ok and record['asr'] and record['replay'])
            print(key,i,ms,record['pass'],flag,record['region'],record.get('erased'),flush=True)
            results.append(record)
        save(a.output,dict(script=digest(Path(__file__)),files=runtime(a.root),model=e.config['checkpoint'],
             cases=fingerprint([ACTIVE,PASSIVE,OFFSETS]),asr=net.backend,rows=results))
    if a.require:assert all(s['pass']for s in results)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Run with assertions')
    p=argparse.ArgumentParser()
    for k in ('work','root','models','output'):p.add_argument(k,type=Path)
    p.add_argument('--require',action='store_true')
    run(p.parse_args())

