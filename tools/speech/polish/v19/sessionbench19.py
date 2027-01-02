"""Evaluate complete files through actual local WAV entry points.

Selection is sealed independently of both hypotheses and model scores.
The same original samples must yield the same Qwen inputs on both sides.
Publish the alternative full and per-segment stock 4B controls separately.
"""
from pathlib import Path
import argparse,tempfile,wave
from collections import Counter
from field19 import letters,data,raw,digest,load,save,fingerprint

PANEL='sessions19'


def destination(a,model):
    return a.work/'wav-test'/((a.version if model=='1.9'else model)+'.json')


def key(a):
    summary=load(a.work/PANEL/'summary.json')
    assert summary['selector']==digest(Path(__file__).with_name(PANEL+'.py'))
    assert summary['manifest']==fingerprint(data(a.work,PANEL))
    return dict(panel=summary,protocol=digest(Path(__file__)))


def read(a,model):
    obj=load(destination(a,model))
    assert obj['key']==key(a) and len(obj['rows'])==obj['key']['panel']['total']
    assert obj['outputs']==fingerprint(obj['rows'])
    return obj


def native(a):
    from bench19 import start,runtime
    if a.action=='1.8':
        from baseline19 import load18
        root=a.parent
        editor,audio,_=load18(root)
    else:
        import torch
        torch.cuda.set_per_process_memory_fraction(.49)
        root=a.model
        editor,audio=start(root)
    opt=[]
    meta=dict(runtime=runtime(root),model=editor.config['checkpoint'],version=getattr(editor,"edition",a.action))
    runs=data(a.work,PANEL)
    from audio18 import ranges
    with tempfile.TemporaryDirectory(dir=a.work,prefix='wav-')as folder,audio.Recognizer(a.sayit/'runtime-2.2.1',a.sayit)as rec:
        path=Path(folder)/'turn.wav'
        for i,obj in enumerate(runs):
            pcm=raw(a.work,obj)
            cuts=list(ranges(pcm))
            assert len(cuts)==2 and cuts[0][0]==0 and cuts[-1][-1]==len(pcm)and cuts[0][1]==cuts[1][0]
            with wave.open(str(path),'wb')as output:
                output.setparams((1,2,16000,0,'NONE','not compressed'))
                output.writeframes(pcm)
            assert audio.read_pcm(path)==pcm
            x,y,stats=audio.transcribe(editor,path,rec)
            assert not any(v for k,v in stats.items()if 'fallback'in k.lower()or k in ('staleAudio','incompleteCheck'))
            assert 1<=stats['segments']<=2
            opt.append(dict(draft=x,out=y,stats=stats,split=cuts[1][0]//32))
            if i%20==19:print(a.action,i+1,flush=True)
    assert meta['runtime']==runtime(root)
    return meta,opt


def stock(a):
    from bounded19 import run_batch,exclusive
    info=load(a.parent/'corpus18.json')['sayit']
    docs=read(a,'1.8')['rows']
    items=[]
    for i,obj in enumerate(docs):
        for j,t in enumerate([obj['draft'],*obj['draft'].splitlines()]):
            assert t.strip()
            items.append((f'{i}-{j}',t))
    found={}
    with exclusive(a.work):
        for i in range(0,len(items),96):
            batch=dict(items[i:i+96])
            found.update(run_batch(a,info,batch))
            print('4B',len(found),flush=True)
    results=[]
    for i,d in enumerate(docs):
        lines=d['draft'].splitlines()
        b=[found[f'{i}-{j}']for j in range(1+len(lines))]
        results.append(dict(full=b[0]['text'],split='\n'.join(v['text']for v in b[1:]),
                            fullCap=int(bool(b[0].get('capped'))),cap=sum(bool(v.get('capped'))for v in b[1:])))
    return dict(worker=info,drafts=fingerprint([v['draft']for v in docs]),
                adapter=digest(Path(__file__).with_name('bounded19.py'))),results


def paired(a):
    docs={name:read(a,name)for name in ('1.8','1.9','4B')}
    draft=[r['draft']for r in docs['1.8']['rows']]
    assert fingerprint(draft)==docs['4B']['model']['drafts']
    assert draft==[r['draft']for r in docs['1.9']['rows']]
    assert [r['split']for r in docs['1.8']['rows']]==[r['split']for r in docs['1.9']['rows']]
    return docs


def score(a):
    from score17 import align,omissions,exact_span
    from score19 import no_fillers,HAN
    docs=paired(a)
    counts=Counter()
    summary={}
    def add(k,group,ref,x,y,t0,cap):
        ctr=summary.setdefault(group,{}).setdefault(k,Counter())
        d,p,extra=align(ref,y)
        same=ref==x
        gaps=[(lo,hi)for lo,hi in omissions(t0[1])if HAN.fullmatch(ref[lo:hi])]
        recover=sum(exact_span(p,lo,hi)for lo,hi in gaps)
        lost=sum(1 for j,a0 in enumerate(t0[1])if a0>=0 and p[j]<0)
        ctr.update(n=1,chars=len(ref),correctInput=int(same),exact=int(d==0),edits=d,changes=int(y!=x),
                   nonFillerChars=len(no_fillers(ref)),nonFillerEdits=align(no_fillers(ref),no_fillers(y))[0],
                   improved=int(d<t0[0]),worse=int(d>t0[0]),damaged=int(same and d>0),lostAligned=lost,
                   gaps=len(gaps),recovered=int(recover),deleted=p.count(-1),inserted=sum(extra),caps=cap)
    for item,prev,ours,worker in zip(data(a.work,PANEL),*(docs[k]['rows']for k in ('1.8','1.9','4B')),strict=True):
        ref=letters(item['expected'])
        x=letters(prev['draft'])
        t0=align(ref,x)
        counts.update(n=1,segments=ours['stats']['segments'],alerts=len(ours['stats'].get('markers',())),
                      repeated=int(item['repeated']>1),changedRows=int(x!=letters(ours['out'])))
        for k,text,cap in [('Qwen',x,0),('1.8',prev['out'],0),('1.9',ours['out'],0),
                           ('4B-file',worker['full'],worker['fullCap']),('4B-split',worker['split'],worker['cap'])]:
            for group in ['all','repeat'if item['repeated']>1 else 'ordinary']:
                add(k,group,ref,x,letters(text),t0,cap)
    for groups in summary.values():
        for c in groups.values():
            c.update(cer=round(100*c['edits']/c['chars'],5),
                     nonFillerCer=round(100*c['nonFillerEdits']/c['nonFillerChars'],5))
    proof={k:dict(model=v['model'],sha256=digest(destination(a,k)),outputs=v['outputs'])for k,v in docs.items()}
    save(a.output,dict(key=key(a),proof=proof,stats=counts,metrics=summary))
    print(counts,{k:(v['cer'],v['improved'],v['worse'])for k,v in summary['all'].items()})


def run(a):
    if a.action=='score':return score(a)
    if a.action=='verify':
        paired(a)
        print('matched')
        return
    dest=destination(a,a.action)
    if dest.exists():raise FileExistsError(dest)
    k=key(a)
    model,rows=stock(a)if a.action=='4B'else native(a)
    assert k==key(a)
    save(dest,dict(key=k,model=model,rows=rows,outputs=fingerprint(rows)))
    read(a,a.action)
    print('done',a.action,len(rows))


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Assertions required')
    p=argparse.ArgumentParser()
    for n in ('work','parent','root','sayit'):p.add_argument(n,type=Path)
    p.add_argument('action',choices=['1.8','4B','1.9','verify','score'])
    p.add_argument('--version')
    p.add_argument('--model',type=Path)
    p.add_argument('--output',type=Path)
    run(p.parse_args())
