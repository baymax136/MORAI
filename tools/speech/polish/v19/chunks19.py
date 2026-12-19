"""Real Qwen fixed-block drafts. No PCM or text is removed.

This additional experiment measures a different application path: a submitted
text draft plus its full WAV. It is not the normal whole-recording result.
Cases are a deterministic subset of existing clips, not more independent audio.
Only the scorer below the inference boundary has access to references.
"""
import argparse,hashlib,time
from pathlib import Path
from field19 import save,load,fingerprint,data,raw,digest
from audio18 import LIBRARY,WEIGHTS,signature,MAX_PCM
from record19 import load_run

GROUPS={
    'blocks-dev':dict.fromkeys(['archive','meeting19','net19','read19','brisk19','pause19'],160),
    'blocks-test':dict(roomcheck19=400,webcheck19=400,readcheck19=260,mixcheck19=30,head19=205,array19=205)}
STEP=3200
MINIMUM=1400
HERE=Path(__file__).resolve()


def blocks(pcm):
    assert 32*(STEP+MINIMUM)<=len(pcm)<=MAX_PCM
    offsets=[0]
    while len(pcm)-offsets[-1]>=32*(STEP+MINIMUM):
        offsets.append(offsets[-1]+32*STEP)
    offsets.append(len(pcm))
    clips=[pcm[a:b] for a,b in zip(offsets,offsets[1:])]
    assert len(clips)>=2 and b''.join(clips)==pcm and all(len(c)>=MINIMUM*32 for c in clips)
    return clips


def select(work,split):
    selected=[]
    paired=set()
    for name,quota in GROUPS[split].items():
        choices=[]
        for i,item in enumerate(data(work,name)):
            if name=='array19' and i in paired:
                continue
            size=(work/item['audio']).stat().st_size
            if 32*(STEP+MINIMUM)<=size<=MAX_PCM:
                key=hashlib.sha256(('block1907/'+item['sha256']).encode('ascii')).digest()
                choices.append((key,i,item['sha256'],size))
        assert len(choices)>=quota,(name,len(choices),quota)
        for _,i,sha,n in sorted(choices)[:quota]:
            selected.append(dict(panel=name,id=i,pcm=sha,samples=n//2))
            if name=='head19':
                paired.add(i)
    assert len(selected)==len({v['pcm'] for v in selected})
    return selected


def freeze(work,split):
    lock=work/'blocks'/(split+'-lock.json')
    rows=select(work,split)
    cfg=dict(stepMs=STEP,minTailMs=MINIMUM,total=len(rows),rows=rows,selection=fingerprint(rows),
             model=WEIGHTS,engine=LIBRARY,implementation=digest(HERE))
    if lock.exists():
        assert load(lock)==cfg
    else:
        save(lock,cfg)
    return cfg


def load_drafts(work,split,partial=False):
    key=freeze(work,split)
    path=work/'blocks'/(split+'-input.json')
    doc=load(path)
    items=doc['rows']
    assert doc['selection']==key['selection'] and 'Vulkan' in doc['backend']
    assert doc['outputs']==fingerprint(items) and (partial or len(items)==key['total'])
    assert len(items)<=key['total']
    for u,v in zip(items,key['rows']):
        assert u['pcm']==v['pcm'] and u['draft']==''.join(u['transcripts'])
        assert u['samples']==v['samples'] and sum(u['sizes'])==u['samples']
        assert len(u['transcripts'])==len(u['sizes'])>=2
    return doc


def record(work,sayit,splits):
    from native19 import Recognizer
    stored={s:freeze(work,s) for s in splits}
    assert len({row['pcm'] for book in stored.values() for row in book['rows']})==sum(s['total'] for s in stored.values())
    with Recognizer(sayit/'runtime-2.2.1',sayit) as net:
        assert 'Vulkan' in net.backend
        for split in splits:
            key=stored[split]
            dest=work/'blocks'/(split+'-input.json')
            rows=[]
            if dest.exists():
                doc=load_drafts(work,split,True)
                assert doc['backend']==net.backend
                rows=doc['rows']
            panels={k:data(work,k) for k in GROUPS[split]}
            t=time.monotonic()
            print('start',split,len(rows),key['total'],net.backend,flush=True)
            for src in key['rows'][len(rows):]:
                wav=raw(work,panels[src['panel']][src['id']])
                chunks=blocks(wav)
                readings=[net.transcribe(c) for c in chunks]
                texts=[s for s,_ in readings]
                rows.append(dict(pcm=src['pcm'],samples=len(wav)//2,
                                 transcripts=texts,draft=''.join(texts),
                                 sizes=[len(c)//2 for c in chunks],
                                 retry=sum(int(bool(v['status'])) for _,v in readings)))
                if len(rows)%40==0 or len(rows)==key['total']:
                    save(dest,dict(rows=rows,backend=net.backend,selection=key['selection'],
                                   outputs=fingerprint(rows)))
                    print(split,len(rows),round(time.monotonic()-t,1),flush=True)
            load_drafts(work,split)


def records(work,split):
    key=freeze(work,split)
    drafts=load_drafts(work,split)
    panels={k:data(work,k) for k in GROUPS[split]}
    whole={k:load_run(work,k,'whole')['rows'] for k in panels}
    for src,t in zip(key['rows'],drafts['rows'],strict=True):
        name,i=src['panel'],src['id']
        pcm=raw(work,panels[name][i])
        assert [len(c)//2 for c in blocks(pcm)]==t['sizes']
        item=whole[name][i]
        assert item['key']==src['pcm']
        yield dict(key=src['pcm'],pcm=pcm,draft=t['draft'],
                   packet=dict(id=signature(pcm),heard=item['heard']))


if __name__=='__main__':
    assert __debug__
    cli=argparse.ArgumentParser()
    cli.add_argument('work',type=Path)
    cli.add_argument('sayit',type=Path)
    cli.add_argument('splits',nargs='+',choices=tuple(GROUPS))
    args=cli.parse_args()
    record(args.work,args.sayit,args.splits)
