"""Falsification checks for the additional acoustic routes on development data.

Replay real, already completed listening tests, then corrupt exactly one kind
of evidence. An artificial decoder that repeats an answer even on silence
must never pass. Nothing here is a new held-out accuracy estimate.
"""
from pathlib import Path
from types import SimpleNamespace
from collections import Counter
import argparse
import sys

from field19 import data,raw,digest,load,save,fingerprint
from bench19 import runtime,Features,Review
from record19 import load_run

PANELS=(('pause19',1712),('everyday19',393),('newspeech19',373),('headdev',232),('followvoice19',965))


def run(a):
    if not __debug__:raise RuntimeError('Enable assertions')
    sys.path[:0]=[str(a.root),str(a.root/'model')]
    import torch
    import audio19,polish19,soundbridge19,soundend19
    for m in (audio19,polish19,soundbridge19,soundend19):
        assert Path(m.__file__).resolve().is_relative_to(a.root.resolve())
    torch.set_num_threads(2)
    e=polish19.Editor(a.root/'model',backend='cpu',threads=2)
    tr=Features(a.work,a.root,e,a.asr)
    def forbid(*args):
        raise AssertionError('Use existing evidence only')
    e.acoustic=forbid
    groups=Counter()
    meta=[]
    for panel,i in PANELS:
        features=load_run(a.work,panel,'whole')
        clip=data(a.work,panel)[i]
        pcm=raw(a.work,clip)
        track=tr(pcm)
        views=features['rows'][i]['heard']
        assert len(views)==3
        text=views[0]
        state=dict(track=track,pcm=pcm,packet=dict(heard=views,id=audio19.signature(pcm)))
        for name in ('polish19r3','polish19r2','stable19'):
            path=a.work/'experiments'/name/(panel+'.json')
            if path.exists():
                record=load(path)
                assert features['source']==record['key']['audio']
                audit=record['results'][i]['audit']
                break
        else:raise FileNotFoundError(panel)
        cache=Review(a.work,SimpleNamespace(models=a.asr,backend=features['backend']),a.root)
        if panel=='pause19':
            check=soundend19.review
        else:
            check=soundbridge19.review
        accepted=check(cache,text,state,audit)
        assert accepted and accepted[1]['acousticRecovery'] and accepted[0]!=text,(panel,i)
        groups['positive']+=1
        old=fingerprint(state['packet'])
        def test(label,rec=cache,example=state,info=audit,shown=text):
            assert check(rec,shown,example,info) is None,(panel,i,label)
            groups[label]+=1
        test('stale',example=dict(state,pcm=pcm[:-32]))
        test('differentDraft',shown='改成'+text)
        test('shortPacket',example=dict(state,packet={**state['packet'],'heard':views[:2]}))
        for j in (1,2):
            alt=list(views)
            alt[j]=text
            test('noAgreement',example=dict(state,packet={**state['packet'],'heard':alt}))
        for flag in ('crossTalk','keepOriginalSpan','keepCritical','keepHistory','keepContrast',
                     'asrFallback','speakerConflict','crowded'):
            test('conflict',info={**audit,flag:1})
        for value in ('',text,accepted[0]):
            constant=SimpleNamespace(decode=forbid,mandarin=lambda pcm:value)
            test('constant',rec=constant)
        assert old==fingerprint(state['packet']) and cache.calls==0
        meta.append(dict(source=clip['sha256'],audit=fingerprint(audit),tests=cache.hits,
                         response=fingerprint(accepted[0]),route=check.__module__))
        print(panel,i,cache.hits,check.__module__,flush=True)
    # A dispute may produce a playback interval only. An old draft,
    # an unrelated interval or conflicting context must not open a cue.
    import crosshear19
    assert Path(crosshear19.__file__).resolve().is_relative_to(a.root.resolve())
    cues=[('pause19',230,True),('net19',495,True),('latestlive19',4464,True),
          ('webcheck19',919,False),('head19',294,False)]
    for panel,i,expected in cues:
        clip=data(a.work,panel)[i]
        pcm=raw(a.work,clip)
        views=load_run(a.work,panel,'whole')['rows'][i]['heard']
        text=views[0]
        track=tr(pcm)
        packet=dict(heard=views,id=audio19.signature(pcm))
        state=dict(track=track,pcm=pcm,packet=packet)
        info=dict(possibleMulti=1)
        flag=crosshear19.inspect(text,state,info)
        assert bool(flag)==expected,(panel,i,flag)
        if flag:
            assert flag['manual'] and flag['acousticConflict'] and not flag.get('accepted')
            assert all(not flag.get(k)for k in ('listenFor','excerpt','suggestion'))
            left,right=flag['reviewMs']
            assert 0<=left<right<=len(pcm)//32
            groups['playbackOnly']+=1
        else:
            groups['quiet']+=1
        for key in ('reviewMs','keepCritical','accepted','manual','overlap','staleAudio','keepOriginalSpan'):
            assert not crosshear19.inspect(text,state,dict(info,**{key:1}))
            groups['cueVeto']+=1
        for other in (dict(packet,id='stale'),dict(packet,heard=views[:2]),
                      dict(packet,heard=[text,text,views[2]])):
            assert not crosshear19.inspect(text,dict(state,packet=other),info)
            groups['cueVeto']+=1
        assert info=={'possibleMulti':1} and views[0]==text
        meta.append(dict(source=clip['sha256'],route='crosshear19',visible=expected))
    out=dict(script=digest(Path(__file__)),runtime=runtime(a.root),model=e.config['checkpoint'],
             groups=groups,cases=meta,developmentOnly=True)
    save(a.out,out)
    print(dict(groups),flush=True)


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    for key in ('work','root','asr','out'):
        p.add_argument(key,type=Path)
    run(p.parse_args())
