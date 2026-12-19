"""Balanced warm A/B check with fresh native requests, no cached ASR."""
from collections import Counter
import argparse,os,random,time
from pathlib import Path
import numpy as np
from field19 import raw,data,save,digest,fingerprint
from bench19 import start,runtime
from record19 import load_run

SAMPLES={'archive':32,'freshroom19':32,'freshlive19':32,'hall19':26,'turnreserve19':26}
CHECK={'turnreserve19':[818,362,649],'freshlive19':[464,788,920],'archive':[58,918],'hall19':[452,306],
       'freshweb19':[918],'hesitate19':[846,29],'meeting19':[282]}


def run(work,model,sayit,output):
    editor,audio=start(model)
    import once19,pipeline19
    rng=random.Random(191233)
    sources=[]
    for k,n in SAMPLES.items():
        origins=data(work,k)
        for j in random.Random(190500).sample(range(len(origins)),n):
            sources.append((k,j,True))
    rng.shuffle(sources)
    for k,ids in CHECK.items():
        for j in ids:sources.append((k,j,False))
    clips={k:data(work,k)for k,_,_ in sources}
    ref={k:load_run(work,k,'whole')['rows']for k in clips}
    timers=[]
    stats=Counter()
    original=os.environ.get('MORAI_POLISH_OVERLAP')
    try:
        with audio.Recognizer(sayit/'runtime-2.2.1',sayit)as rec:
            for k,j in [('archive',58),('hall19',452)]:
                audio.recognize(editor,raw(work,clips[k][j]),rec)
            for index,(k,j,randomized) in enumerate(sources):
                pcm=raw(work,clips[k][j])
                pair={}
                for h in ('01'if index%2 else '10'):
                    os.environ['MORAI_POLISH_OVERLAP']=h
                    if h=='1':assert pipeline19.use(editor,pcm,rec,'')
                    t=time.perf_counter()
                    value=audio.recognize(editor,pcm,rec)
                    delay=round((time.perf_counter()-t)*1000,3)
                    assert once19.frame(pcm)is None
                    assert value[0]==ref[k][j]['heard'][0],(k,j,h)
                    assert not any(v for tag,v in value[2].items()if 'fallback'in tag.lower())
                    pair[h]=value,delay
                assert pair['1'][0]==pair['0'][0],(k,j,pair)
                x,y,info=pair['1'][0]
                if (k,j)==('turnreserve19',818):
                    assert x==y and info.get('keepRestart')
                stats.update(n=1,manual=int(bool(info.get('manual'))),accepted=int(bool(info.get('accepted'))))
                timers.append([k,j,randomized,clips[k][j]['sha256'],fingerprint([x,y,info]),
                               pair['0'][1],pair['1'][1],int(bool(info.get('review')))])
                if len(timers)%20==0:print(len(timers),stats,flush=True)
    finally:
        if original is None:os.environ.pop('MORAI_POLISH_OVERLAP',None)
        else:os.environ['MORAI_POLISH_OVERLAP']=original
    result={}
    for kind in ['all','review','other','selected']:
        z=np.array([[a,b]for _,_,trial,_,_,a,b,v in timers if
                    (not trial if kind=='selected'else trial and (kind=='all'or bool(v)==(kind=='review')))])
        result[kind]=dict(n=len(z),faster=int((z[:,0]>z[:,1]).sum()),
                           mean=np.round(z.mean(0),2).tolist(),quantiles=np.round(np.percentile(z,[50,90,95],axis=0),2).tolist())
        print(kind,result[kind],flush=True)
    save(output,dict(script=digest(Path(__file__)),files=runtime(model),model=editor.config['checkpoint'],
                     stats=stats,timing=result,verified=True,cases=timers))


if __name__=='__main__':
    p=argparse.ArgumentParser()
    for arg in ('work','model','sayit','output'):p.add_argument(arg,type=Path)
    if not __debug__:raise RuntimeError('Assertions required')
    run(**vars(p.parse_args()))
