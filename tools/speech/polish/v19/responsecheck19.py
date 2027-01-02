"""Counterfactual regression of possible short overlapping response listen-back.

Known development audio only. Uses original PCM and the unmodified stock
ASR first, then the same controls through the paired evaluation entry point.
No reference timing or word is passed to the detector.
"""
from pathlib import Path
import argparse
from bench19 import start,runtime,Review,Features,observe
from field19 import digest,save,fingerprint,data,raw
from record19 import load_run

# Targets are inspection times only. No asserted transcription on ambiguous audio.
FIXTURES=[('overlap19',12,154),('overlap19',68,22),('inter19',234,93),('crowdreserve19',95,53)]
CONTROLS=[('inter19',183),('inter19',217),('inter19',235),('inter19',428),('crowdreserve19',386),
          ('archive',273),('archive',669),('meeting19',568),('freshroom19',755)]
SHIFTS=[-55,0,55]


def clean(text,value,info):
    return (value==text and not any(info.get(name)for name in
            ('accepted','added','applied','suggestion','listenFor','excerpt','verifiedWord')))


def run(args):
    import torch
    torch.cuda.set_per_process_memory_fraction(.48)
    e,a=start(args.root)
    from relisten19 import mute
    from clockwave19 import milliseconds
    records=[]
    with a.Recognizer(args.models/'runtime-2.2.1',args.models) as net:
        track=Features(args.work,args.root,e,net.models)
        rec=Review(args.work,net,args.root)
        for panel,n,frame in FIXTURES+[(k,i,None)for k,i in CONTROLS]:
            original=data(args.work,panel)[n]
            pcm=raw(args.work,original)
            heard=load_run(args.work,panel,'whole')['rows'][n]['heard']
            before,out,trace=a.recognize(e,pcm,net)
            z=observe(e,a,rec,track,pcm,heard[0],heard)
            active=bool(trace.get('responseReview'))
            proof=dict(panel=panel,number=n,hash=original['sha256'],ms=trace.get('reviewMs'),
                immutable=clean(before,out,trace),active=active,asr=before==heard[0],
                same=out==z['auto'] and bool(z['audit'].get('responseReview'))==active,
                test=frame is not None,guards=[],masked=[])
            if frame is not None:
                t=milliseconds(frame)
                proof['located']=bool(active and proof['ms'] and proof['ms'][0]<t<proof['ms'][1]
                                   and trace.get('manual') and a.tag(trace)=='overlap' and not a.allow_revision(trace,dict(spontaneous=1)))
                for kw in [dict(context='逐字记录原文。'),dict(packet=dict(id='invalid',heard=heard))]:
                    value,audit=a.request(e,before,pcm,net,initial=before,**kw)
                    proof['guards'].append(value==before and not audit.get('responseReview'))
                for delta in SHIFTS:
                    cut=mute(pcm,t-345+delta,t+380+delta)
                    assert a.signature(cut)!=a.signature(pcm)
                    v,h=a.request(e,before,cut,net,initial=before)
                    proof['masked'].append(v==before and not h.get('responseReview') and not h.get('accepted'))
            proof['pass']=(all(proof[k] for k in ('immutable','asr','same')) and
                           (proof.get('located')if proof['test']else not active) and
                           all(proof['guards']+proof['masked']))
            print(panel,n,proof['pass'],active,proof['ms'],proof['guards'],proof['masked'],flush=True)
            records.append(proof)
        save(args.output,dict(checkpoint=e.config['checkpoint'],script=digest(Path(__file__)),runtime=runtime(args.root),
                              gpu=net.backend,cases=fingerprint([FIXTURES,CONTROLS,SHIFTS]),rows=records))
    if args.require:assert all(z['pass'] for z in records)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Run with assertions')
    p=argparse.ArgumentParser()
    for key in ('work','root','models','output'):p.add_argument(key,type=Path)
    p.add_argument('--require',action='store_true')
    run(p.parse_args())

