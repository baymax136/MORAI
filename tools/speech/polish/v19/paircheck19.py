"""Cross-utterance listening and counterfactual regressions on open development files.

The 834 joins correspond to 583 audio files. Reusing the 35 displaced
prefixes for each join is a diagnostic control, never a fresh corpus or
a blind estimate. Nothing in this module is imported by the application.
"""
import argparse,random
from collections import Counter
from pathlib import Path
from bench19 import start,Features,Review,runtime
from field19 import data,digest,fingerprint,load,raw,save
from record19 import load_run


def samples(work):
    from audio18 import signature
    for k in ('talkdev','flowdev','talk19','flow19'):
        doc=load(work/'observations'/(k+'-long.json'))
        assert fingerprint(doc['records'])==doc['hash']
        for i,(row,rec)in enumerate(zip(data(work,k),doc['records'],strict=True)):
            assert row['sha256']==rec['sha']
            pcm=raw(work,row)
            parts=rec['segments']
            for no,(left,right)in enumerate(zip(parts,parts[1:]),1):
                if left['end']!=right['start']:continue
                a=pcm[left['start']:left['end']]
                b=pcm[right['start']:right['end']]
                assert signature(a)==left['id'] and signature(b)==right['id']
                yield (k,i,no),left['heard'][0],right['heard'][0],b


def alterations(pcm,side,ms):
    from relisten19 import mute
    center=sum(ms)//2-40
    for dx in (200,340):
        yield side,mute(pcm,center-dx,center+dx)


def run(a):
    import torch
    torch.cuda.set_per_process_memory_fraction(.48)
    e,audio=start(a.root)
    import pairaudio19
    feat=Features(a.work,a.root,e,a.models)
    evidence=dict(code=digest(Path(__file__)),model=e.config['checkpoint'],engine=runtime(a.root))
    idx=list(samples(a.work))
    evidence['source']=fingerprint([(key,s,t,len(pcm))for key,s,t,pcm in idx])
    rng=random.Random(3314)
    tags=[];shuffled=[];counts=Counter()
    for (key,s,t,pcm)in idx:
        track=feat(pcm)
        hints=list(pairaudio19.sites(track,s,t))
        if hints:tags.append(key)
        counts['original']+=1
        for j in rng.sample([ix for ix,(other,*_)in enumerate(idx)if other[:2]!=key[:2]],35):
            counts['swaps']+=1
            if list(pairaudio19.sites(track,idx[j][1],t)):
                shuffled.append((key,j))
    assert len(idx)==834 and counts['swaps']==29190
    print('First screen',len(idx),len(tags),counts['swaps'],len(shuffled),flush=True)
    targeted=[]
    with audio.Recognizer(a.models/'runtime-2.2.1',a.models) as live:
        net=Review(a.work,live,a.root)
        for k,i,n in tags:
            pcm=raw(a.work,data(a.work,k)[i])
            parts=load(a.work/'observations'/(k+'-long.json'))['records'][i]['segments']
            x,y,stats=audio.transcribe_pcm(e,pcm,live)
            assert x=='\n'.join(item['heard'][0]for item in parts)
            hints=[z for z in stats['markers'] if z.get('kind')=='compare'and z.get('segment')==n+1]
            audit=dict(key=[k,i,n],intact=x==y,marks=len(hints),muted=[],protected=[])
            if hints:
                assert stats.get('manual') and stats.get('pairedReview') and len(hints)==1
                h=hints[0]
                left=stats['times'][n-1]
                right=stats['times'][n]
                assert left[0]<=h['compareMs'][0]<h['compareMs'][1]<=left[1]
                assert right[0]<=h['startMs']<h['endMs']<=right[1]
                assert x.splitlines()[n-1].count(h['earlier'])==1 and x.splitlines()[n].count(h['current'])==1
                assert not audio.allow_revision(stats,{'spontaneous':1})
                assert not h.keys()&{'listenFor','suggestion','excerpt'}
                audit['times']=[h['compareMs'],[h['startMs'],h['endMs']]]
                for side,interval in enumerate(audit['times']):
                    for _,muted in alterations(pcm,side,interval):
                        pair=pairaudio19.Pairing(True)
                        mark=None
                        for j in (n-1,n):
                            s=parts[j]
                            wave=muted[s['start']:s['end']]
                            draft=s['heard'][0]
                            mark=pair.check(e,net,wave,s['start'],j+1,feat(wave),draft,draft,{})
                        audit['muted'].append(mark is None)
                for kw in (dict(terms=[h['current']]),dict(context='请逐字保留原话。')):
                    u,v,g=audio.transcribe_pcm(e,pcm,net,**kw)
                    audit['protected'].append(x==u and u==v and not g.get('pairedReview'))
            targeted.append(audit)
            print(k,i,n,audit,flush=True)
        extra=[]
        for k,ix,expect in [('freshroom19',2405,'uncertainJoin'),('freshweb19',32,'keep'),('hesitate19',29,'clockRestored')]:
            sample=data(a.work,k)[ix]
            wave=raw(a.work,sample)
            heard=load_run(a.work,k,'whole')['rows'][ix]['heard']
            x,y,g=audio.recognize(e,wave,live)
            assert x==heard[0]
            if expect=='clockRestored':
                from score17 import align
                from field19 import letters
                ref=letters(sample['expected'])
                assert g.get('clockRestored') and g.get('added')==2 and align(ref,letters(y))[0]+2==align(ref,letters(x))[0]
            else:assert x==y and not g.get('accepted')
            if expect=='uncertainJoin':
                assert g.get(expect) and g.get('manual') and 'listenFor'not in g
            controls=[]
            if expect!='keep':
                begin,end=g['reviewMs']
                assert 0<=begin<end<=len(wave)//32
                from relisten19 import mute
                t=(begin+end)//2-20
                for da,db in [(-160,160),(-210,110),(-110,210),(-250,250)]:
                    z,s=audio.request(e,x,mute(wave,t+da,t+db),net,initial=x)
                    controls.append(z==x and not s.get('accepted') and not s.get(expect))
                z,s=audio.request(e,x,wave,net,initial=x,context='请逐字保留原话。')
                assert z==x and not s.get('accepted') and not s.get(expect)
            extra.append(dict(panel=k,index=ix,type=expect,guards=controls))
            print(k,ix,expect,controls,flush=True)
    evidence.update(checks=counts,spurious=shuffled,probes=targeted,short=extra)
    save(a.output,evidence)
    if a.require:
        assert not shuffled and len(targeted)==2
        assert all(d['intact']and d['marks']==1 and len(d['muted'])==4 and all(d['muted']+d['protected'])for d in targeted)
        assert all(all(d['guards'])for d in extra)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Assertions disabled')
    p=argparse.ArgumentParser()
    for key in ('work','root','models','output'):p.add_argument(key,type=Path)
    p.add_argument('--require',action='store_true')
    run(p.parse_args())
