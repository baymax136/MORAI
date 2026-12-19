"""Ablate both voicing checkpoints on development turns.

Scan the union of eligible sites on unmodified single-clip encoder output.
A sample outside this union cannot be changed by this module. Re-run the
original editor and each complete checkpoint on the union. Development
manifests only. This script never sees second-reserve recordings.
"""
from pathlib import Path
import argparse,sys,time
from collections import Counter
from field19 import data,load,save,digest,fingerprint,raw,letters
from bench19 import runtime

PANELS=('archive meeting19 net19 read19 switch19 hall19 brisk19 pause19 roomcheck19 '
        'webcheck19 readcheck19 head19 array19 overlap19 headdev arraydev interdev inter19 intent19').split()


def inputs(args):
    a,b=args.roots
    assert runtime(a)==runtime(b)
    homes=[p/'model'for p in args.roots]
    configs=[load(p/'generator.json')for p in homes]
    assert [c['voicing']for c in configs]==['bigrams-v1','bigrams-v2']
    assert {k:v for k,v in configs[0]['files'].items()if k!='voicing.bin'}=={
            k:v for k,v in configs[1]['files'].items()if k!='voicing.bin'}
    return homes,configs


def prepare(args):
    import torch
    homes,configs=inputs(args)
    sys.path[:0]=[str(args.roots[0]),str(homes[0])]
    from record19 import load_run
    from phonetic13 import Index
    from alignment19 import Track,Alphabet
    from jointvoice19 import read
    from encoder19 import Acoustic
    from voicing19 import network
    from weights19 import TAPS
    from audio19 import Listener
    from polish19 import Editor
    from weakword19 import locate
    torch.set_num_threads(2)
    torch.cuda.set_per_process_memory_fraction(.26)
    alpha=Alphabet(Index(homes[0]/'readings.gz'))
    editor=Editor(homes[0],backend='cpu',threads=2)
    base=Listener(editor,args.sayit)
    settings=[read(h,c) for h,c in zip(homes,configs)]
    arch=sorted(set(TAPS)|set(settings[1][0]))
    tower=base.extract
    tower.levels=tuple(arch)
    slots=[[arch.index(t)for t in levels]for levels,_ in settings]
    nets=[network(blob,'cuda')for _,blob in settings]
    cases=[]
    t=time.monotonic()
    proof={}
    with torch.inference_mode():
        for name in PANELS:
            source=data(args.work,name)
            texts=load_run(args.work,name,'whole')['rows']
            proof[name]=dict(n=len(source),audio=fingerprint([z['sha256']for z in source]),
                             drafts=fingerprint([line['heard'][0]for line in texts]))
            count=0
            for i,(row,v)in enumerate(zip(source,texts,strict=True)):
                line=v['heard'][0]
                batch=tower(raw(args.work,row))
                views=[batch[:,idx]for idx in slots]
                track=Track(alpha,base.net(views[0][None]).log_softmax(-1)[0].cpu().numpy())
                track.simultaneous=base.speakers(views[0][None]).sigmoid()[0].cpu().numpy()
                pos=[locate(track,line,net(a[None])[0].cpu().numpy())for net,a in zip(nets,views)]
                if any(pos):
                    cases.append([name,i,[p.index if p else None for p in pos]])
                    count+=1
            print(name,count,len(cases),round(time.monotonic()-t,1),flush=True)
    save(args.output,dict(cases=cases,inputs=proof,policies=[c['checkpoint']for c in configs],
                           implementation=runtime(args.roots[0]),method=digest(Path(__file__))))


def run(args):
    from bench19 import start,Review
    inputs0=load(args.output)
    index=int(args.version)
    home=args.roots[index]
    assert inputs0['method']==digest(Path(__file__)) and inputs0['implementation']==runtime(home)
    editor,audio=start(home)
    from record19 import load_run
    from score17 import align,omissions
    assert inputs0['policies'][index]==editor.config['checkpoint']
    import weakword19
    cache={}
    observations=[]
    with audio.Recognizer(args.sayit/'runtime-2.2.1',args.sayit)as rec:
        reading=Review(args.work,rec,home)
        for name,i,spots in inputs0['cases']:
            assert name in PANELS
            if name not in cache:
                cache[name]=(data(args.work,name),load_run(args.work,name,'whole')['rows'])
            records,words=cache[name]
            x=words[i]['heard'][0]
            pcm=raw(args.work,records[i])
            packet=dict(id=audio.signature(pcm),heard=words[i]['heard'])
            t=editor.acoustic(args.sayit,pcm)
            seed=weakword19.locate(t,x,t.voicing)
            assert (seed.index if seed else None)==spots[index]
            draft=editor.analyze(x)
            a,b=audio._first(editor,x,pcm,reading,context='',terms=(),loss=None,full=False,initial=x,
                            draft=draft,listener=None,packet=packet,observations=None)
            y,s=audio.request(editor,x,pcm,reading,initial=x,draft=draft,packet=packet)
            assert not s.get('incompleteCheck') and not b.get('incompleteCheck')
            assert not s.get('weakWord') or seed
            assert y==a or s.get('weakWord') and b.get('accepted',0)==0 and a==x
            gold=letters(records[i]['expected'])
            old,prior,new=[align(gold,letters(k))for k in (x,a,y)]
            target=seed.word if seed and s.get('weakWord')else None
            hits=sum(bool(target==gold[l:r]) for l,r in omissions(old[1]))
            observations.append(dict(name=name,n=i,changed=a!=y,cued=bool(s.get('weakWord')),
                same=old[0]==0,score=prior[0]-new[0],manual=int(bool(s.get('manual')))-int(bool(b.get('manual'))),
                literal=hits,profile=bool(seed),match=fingerprint([x,a,y]),added=s.get('added',0)))
            if len(observations)%20==0:
                print(index,len(observations),flush=True)
    totals=Counter()
    for obs in observations:
        totals.update({key:int(obs[key])for key in ('profile','changed','cued','score','manual','literal')})
        totals.update(worse=int(obs['score']<0),better=int(obs['score']>0),
                      damaged=int(obs['same'] and obs['score']<0))
    save(args.output.with_suffix('.'+str(index)+'.json'),
        dict(source=digest(args.output),results=observations,summary=dict(totals)))
    print(index,dict(totals),flush=True)


if __name__=='__main__':
    assert __debug__
    p=argparse.ArgumentParser()
    p.add_argument('work',type=Path)
    p.add_argument('sayit',type=Path)
    p.add_argument('roots',type=Path,nargs=2)
    p.add_argument('output',type=Path)
    p.add_argument('version',choices=['prepare','0','1'])
    a=p.parse_args()
    if a.version=='prepare':
        prepare(a)
    else:
        run(a)

