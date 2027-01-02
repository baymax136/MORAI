"""Counterfactual regression on known development recordings, not a blind score.

The model sees only the PCM in the live test. Locale-independent case
coordinates are used solely to check where the detector acted and to mute
that small region for the subsequent negative controls.
"""
import argparse,time
from pathlib import Path
from bench19 import start,Features,Review,observe,runtime
from field19 import letters,data,raw,save,digest,fingerprint
from record19 import load_run
from score17 import align

# Earlier real disagreements. (panel, index, character, frame, removed, supplied)
CASES=[('archive',58,4,11,'休','觉'),('freshlive19',788,20,77,'','个'),('hesitate19',846,12,27,'','是')]
MASKS=[(-128,128),(-174,94),(-92,176),(-180,180)]


def verify(a):
    import torch
    torch.cuda.set_per_process_memory_fraction(.48)
    editor,audio=start(a.root)
    from relisten19 import mute
    from clockwave19 import milliseconds
    rows=[]
    with audio.Recognizer(a.models/'runtime-2.2.1',a.models)as live:
        feat=Features(a.work,a.root,editor,a.models)
        replay=Review(a.work,live,a.root)
        for panel,n,i,frame,old,word in CASES:
            item=data(a.work,panel)[n]
            pcm=raw(a.work,item)
            heard=load_run(a.work,panel,'whole')['rows'][n]['heard']
            text=heard[0]
            x=letters(text)
            assert x[i:i+len(old)]==old
            target=x[:i]+word+x[i+len(old):]
            ref=letters(item['expected'])
            assert align(ref,target)[0]+1==align(ref,x)[0]
            started=time.perf_counter()
            draft,out,g=audio.recognize(editor,pcm,live)
            ms=round(1000*(time.perf_counter()-started))
            replayed=observe(editor,audio,replay,feat,pcm,text,heard)
            row=dict(panel=panel,index=n,signature=audio.signature(pcm),ms=ms,
                     unchanged=draft==text,automatic=letters(out)==target,
                     verified=bool(g.get('syllableVerified') and g.get('accepted') and g.get('position')==i),
                     replayed=replayed['auto']==out,guards=[],mutes=[])
            for t,kw in [(text,dict(terms=[x[i-2:i+2]])),(out,{}),(text,dict(context='请逐字保留原话，不要改写。'))]:
                z,stats=audio.request(editor,t,pcm,live,initial=t,**kw)
                row['guards'].append(z==t and not stats.get('syllableVerified'))
            c=milliseconds(frame)
            for da,db in MASKS:
                silent=mute(pcm,c+da,c+db)
                assert audio.signature(silent)!=audio.signature(pcm)
                z,stats=audio.request(editor,text,silent,live,initial=text)
                row['mutes'].append(z==text and not(stats.get('accepted')or stats.get('syllableVerified')))
            row['pass']=all(row[k]for k in ('unchanged','automatic','verified','replayed'))and all(row['guards']+row['mutes'])
            print(panel,n,row['pass'],ms,flush=True)
            rows.append(row)
        save(a.output,dict(source=digest(Path(__file__)),cases=fingerprint([CASES,MASKS]),
            model=editor.config['checkpoint'],runtime=runtime(a.root),asr=live.backend,rows=rows))
        if a.require:assert len(rows)==len(CASES) and all(r['pass']for r in rows)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Use assertions')
    p=argparse.ArgumentParser()
    for key in ('work','root','models','output'):p.add_argument(key,type=Path)
    p.add_argument('--require',action='store_true')
    verify(p.parse_args())
