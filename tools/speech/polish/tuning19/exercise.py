"""Regression tests with live native decodes, then with identical replay inputs."""
from pathlib import Path
import argparse
import sys
import time
import hashlib

HERE=Path(__file__).resolve().parent
sys.path.append(str(HERE))
from bench19 import start,runtime
from field19 import data,raw,digest,fingerprint,save
from record19 import load_run
from native_replay19 import Reused,observe

# Development recordings only. Neither the ASR worker nor the editor is
# given the labels or the test identifiers. Revisit one non-adjacent clip.
CASES={
    'indoor19':(495,532),
    'floor19':(190,3034,2048,2000,342,385,891,2376,3139,3386,2189,3196,4004,3034),
    'fieldtalk19':(972,301),
    'lapel19':(60,),
    'read19':(287,),
    'fluency19':(515,977),
    'brief19':(2083,2221,3245),
    'retake19':(415,),
    'archive':(424,58),
    'switchback19':(61,),
    'turnreserve19':(423,),
    'array19':(541,),
}
OPTIMIZED={
    ('followvoice19',1646):4,('freshlive19',920):2,('hall19',397):2,
    ('hall19',1369):2,('hall19',1466):2,('latestlive19',3561):1,
    ('meeting19',326):2,('webcheck19',1027):1,
    ('chorus19',139):-1,('fluency19',422):-1,('lapel19',212):-1,
    ('arraydev',496):0,('exchange19',68):0,('exchange19',354):0,
    ('floor19',3214):0,('fluency19',447):0,('switchback19',31):0,
}
ENDING={('dialoguefix19',277),('indoor19',291),('indoor19',333)}
RETAIN={('floor19',i)for i in (2048,342,2000,3196,4004,2189)}
RETAIN.update({('fieldtalk19',972),('fluency19',977),('brief19',2083),
               ('brief19',2221),('brief19',3245),('retake19',415),('archive',424),
               ('switchback19',61),('turnreserve19',423),('array19',541)})


def run(a):
    import torch
    w=a.work
    editor,audio=start(a.model)
    clips=[]
    tests=CASES.copy()
    if (a.model/'model'/'endcue19.py').is_file():
        for name,idx in sorted(ENDING):
            tests[name]=(*tests.get(name,()),idx)
    if a.crops:tests={}
    for name,idx in OPTIMIZED:
        tests[name]=(*tests.get(name,()),idx)
    for panel,ids in tests.items():
        items=data(w,panel)
        obs=load_run(w,panel,'whole')
        for i in ids:
            record=obs['rows'][i]
            pcm=raw(w,items[i])
            assert record['key']==hashlib.sha256(pcm).hexdigest()
            clips.append((panel,i,pcm,record,obs['backend']))
    problems=[]
    results=[]
    with torch.inference_mode(),audio.Recognizer(a.sayit/'runtime-2.2.1',a.sayit)as native:
        direct=[]
        for k,i,wave,packet,backend in clips:
            if backend!=native.backend:raise ValueError('Different ASR backend')
            t=time.perf_counter()
            x,y,stats=audio.recognize(editor,wave,native)
            if x!=packet['heard'][0]:raise ValueError('Primary ASR mismatch')
            if stats.get('incompleteCheck'):raise RuntimeError('Incomplete acoustic checks')
            elapsed=round((time.perf_counter()-t)*1000,2)
            active=x!=y
            source=bool(stats.get('sourceWord'))
            meta=dict(name=k,id=i,changed=active,manual=bool(stats.get('manual')),
                      consensus=bool(stats.get('phonemeConsensus')),
                      source=source,cue=bool(stats.get('unconfirmedGap')),ms=elapsed,
                      region=stats.get('reviewMs'),verified=bool(stats.get('confirmedSource')),
                      compressed=bool(stats.get('echoReview')),ending=bool(stats.get('unsteadyEnding')),
                      output=fingerprint([x,y]))
            errors=[]
            if (k,i) in OPTIMIZED:
                target=OPTIMIZED[k,i]
                meta.update(windows=stats.get('windows',0),crops=True)
                if target>0:
                    if not (active and stats.get('accepted') and stats.get('added')==target):
                        errors.append('lost verified repair')
                elif active or bool(stats.get('manual'))!=(target<0):
                    errors.append('incorrect decision after early stop')
            if (k,i)in RETAIN and active:errors.append('unintended change')
            if k=='floor19'and i==3034 and not(active and source and y.replace('我们','')==x):
                errors.append('lost voiced word')
            if (k,i)in {('floor19',2000),('floor19',342),('retake19',415),('brief19',2083)}:
                if not (meta['cue'] and meta['manual']):errors.append('lost manual alert')
            if k=='retake19'and i==415 and not (stats.get('listenOnly') and
                    not stats.get('listenFor') and not stats.get('suggestion')):
                errors.append('unguarded text hint')
            if (k,i) in {('fieldtalk19',301),('lapel19',60)}:
                old,new=('强制写','强制性') if k=='fieldtalk19' else ('抽场','操场')
                if not (active and meta['consensus'] and old in x and y==x.replace(old,new,1)
                        and stats.get('acousticVotes')==6 and stats.get('agreement')==2):
                    errors.append('unverified syllable')
            if k=='read19' and not (active and '抓获' in y and y==x.replace('抓或','抓获',1)):
                errors.append('spelling regression')
            # V608 says wu3 jiao4, as in the original session transcript.
            # The fluent first pass wu3 xiu1 is contradicted by the recording.
            if k=='archive' and i==58 and not ('午休' in x and y==x.replace('午休','午觉',1)
                    and stats.get('syllableVerified') and stats.get('syllableVotes',0)>=10):
                errors.append('missed acoustically verified syllable')
            if (k,i) in ENDING:
                area=meta['region']
                if not (not active and meta['ending'] and meta['manual'] and area and
                        area[1]==len(wave)//32 and 0<area[1]-area[0]<=2300 and
                        not any(stats.get(v)for v in ('suggestion','listenFor','excerpt','accepted'))):
                    errors.append('missing or unsafe end time')
            if k=='indoor19' and i in (495,532):
                word='地方' if i==495 else '就是'
                if not (meta['verified'] and active and y.count(word)==x.count(word)+1 and
                        y[:y.index(word)]+y[y.index(word)+2:]==x and stats['added']==2
                        and stats['anchoredViews']>=4 and stats['maskedViews']==stats['shiftControls']==2
                        and (i==495 or stats['isolatedViews']>=2)):
                    errors.append('unverified addition')
            if any(v for k0,v in stats.items() if v and 'fallback'in k0.lower()):
                errors.append('unexpected fallback')
            if errors:problems.append([k,i,errors])
            results.append(meta)
            direct.append((x,y,stats))
            print(k,i,elapsed,int(active),int(meta['manual']),meta['region'],errors,flush=True)
        bound=Reused(w,native,a.model)
        native.transcribe=bound.transcribe
        native.decode=bound.decode
        native.mandarin=bound.mandarin
        for (k,i,wave,packet,_),(x,y,stats)in zip(clips,direct,strict=True):
            bound.bind(wave,packet)
            seen=observe(editor,audio,native,wave,x)
            if seen['auto']!=y or any(seen['audit'].get(key)!=stats.get(key)
                    for key in ('reviewMs','manual','accepted','added','listenFor','confirmedSource','phonemeConsensus','unsteadyEnding')):
                problems.append([k,i,['changed under replay']])
    doc=dict(runtime=runtime(a.model),script=digest(Path(__file__)),sameBackend=True,
             n=len(results),cases=results,problems=problems,verified=not problems,
             order=fingerprint([p['key']for _,_,_,p,_ in clips]))
    save(a.out,doc)
    print('summary',doc['n'],len(problems),'issues')
    if problems:raise RuntimeError(problems)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Assertions required')
    p=argparse.ArgumentParser(description=__doc__)
    for k in ('work','model','sayit','out'):
        p.add_argument(k,type=Path)
    p.add_argument('--crops',action='store_true',help='Only the short-circuit comparison cases')
    run(p.parse_args())
