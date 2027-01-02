"""Strict pairing, no pooling of development and fresh panels, no private per-clip output."""
from __future__ import annotations
from collections import Counter,defaultdict
from pathlib import Path
import sys,json,re,hashlib,statistics,math
HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
from audio_eval import get,identity
from field19 import letters,fingerprint,digest,load,save,h
from textbench import tests
from score17 import align,omissions,exact_span
from score19 import HAN
from intent17 import checks
from timing_eval import TIMED
COHORTS={'verified19':'02 09 07 16','other19':'08 23','meetingDev':'M',
         'newSpeech':'19 14 06 13','newMeeting':'N','newDev':'D'}
TAGS=['p18','p19','s4','p20','final']


def textual(rows,items):
    totals=Counter()
    for z,v in zip(rows,items,strict=True):
        x,y,a,b=map(letters,(z['input'],z['expected'],v['text'],v['revision']))
        if z['group']=='revision':
            facts,passed=checks(v['revision'],z['patterns'],z['obsolete'])
            totals['turns']+=1
            totals['pass']+=passed
            totals[z['category']+'_count']+=1
            totals[z['category']+'_pass']+=passed
            totals['missing']+=not facts
            totals['changedMissing']+=int(not facts and b!=x)
            totals['kept']+=int(b==x)
            totals['turnExact']+=b==y
            totals['literalTurnKept']+=a==x
        elif z['group']=='semantic':
            totals['semantic']+=1
            totals['correct']+=a==y
            totals['wrong']+=a!=x and a!=y
            totals['semanticHeld']+=a==x
        elif z['group'].startswith('gap'):
            totals['gaps']+=1
            totals['filled']+=a==y
            totals['gapOther']+=a!=x and a!=y
        else:
            assert x==y
            totals['controls']+=1
            totals['unchanged']+=x==a
            totals['surfaceSame']+=z['input']==v['text']
            totals['previewSame']+=x==b
    return dict(totals)


def words(w):
    out={}
    names=set()
    for suite in ['new','legacy']:
        rows=tests(suite);fp=fingerprint(rows)
        inputs={h(z['input'])for z in rows}
        assert len(inputs)==len(rows) and not inputs&names
        names|=inputs
        panel=dict(n=len(rows),input=fp)
        for tag in TAGS:
            if tag=='p20' and not (w/'text'/(tag+'-'+suite+'.json')).exists():continue
            doc=load(w/'text'/(tag+'-'+suite+'.json'))
            assert doc['n']==len(rows) and doc['inputs']==fp and doc['outputs']==fingerprint(doc['items'])
            panel[tag]=dict(textual(rows,doc['items']),hash=doc['outputs'])
        out[suite]=panel
    return out


def context(w):
    out={}
    for suite in ('new','legacy'):
        sets={}
        for tag in ('p19','p20'):
            data=load(w/'text'/('context-'+tag+'.json'))[suite]
            assert sets.setdefault('inputs',data['inputs'])==data['inputs']
            stats=defaultdict(Counter)
            for item in data['items']:
                s=stats[item['kind']]
                s['n']+=1
                for k in ['without','withPrior','risk','changed','held']:s[k]+=item[k]
            sets[tag]={k:dict(v)for k,v in stats.items()}
        out[suite]=sets
    return out


def result(w,key,tag,rows,first,allow_partial=False):
    file=w/'numbers'/(tag+'-'+key+'.json')
    doc=load(file)
    assert doc['source']==fingerprint(rows)and doc['primary']==fingerprint(first)
    assert doc['results']==fingerprint(doc['items'])
    assert len(doc['items'])==len(rows) or allow_partial
    return doc


def compare(clip,draft,item):
    y,x,z=map(letters,(clip['expected'],draft['text'],item['text']))
    d,idx,_=align(y,x)
    if z==x:dist,path=d,idx
    else:dist,path,_=align(y,z)
    gaps=[(a,b)for a,b in omissions(idx) if HAN.fullmatch(y[a:b])]
    match=sum(exact_span(path,a,b)for a,b in gaps)
    trace=item.get('trace',{})
    assert not any(v and ('fallback' in k.lower() or k=='incompleteCheck') for k,v in trace.items())
    return dict(n=1,seconds=clip['seconds'],characters=len(y),errors=dist,better=int(dist<d),
        worse=int(dist>d),draftCorrect=int(not d),damage=int(not d and dist>0),
        changed=int(z!=x),gaps=len(gaps),recovered=match,gapWins=match if dist<d else 0,
        gapClips=bool(gaps),reviewedGaps=bool(gaps and (trace.get('review') or trace.get('manual'))),
        alerts=bool(trace.get('manual')),alertsClean=int(not d and trace.get('manual',0)),
        checks=bool(trace.get('review')),accepted=bool(trace.get('accepted')),localized=bool(trace.get('reviewMs')),
        temporal=bool(trace.get('temporalRepair')),semantic=bool(trace.get('spellingVerified')))


def summary(t):
    return dict(t,seconds=round(t['seconds'],3),cer=round(100*t['errors']/t['characters'],6))


def oldproof(parent,rows,first):
    old=load(parent/'evaluation/lock.json')['audio']
    matched={}
    for name,seq in [('chatshow19','02 09'),('livemix19','07 16')]:
        clips=sum([rows[k]for k in seq.split()],[])
        texts=sum([first[k]for k in seq.split()],[])
        order=sorted(range(len(clips)),key=lambda i:h('selector19/'+clips[i]['code']))
        obj={x:fingerprint([src[i][k]for i in order])for x,src,k in (
             ('labels',clips,'expected'),('audio',clips,'sha256'),('inputs',texts,'text'))}
        assert all(old[name][k]==v for k,v in obj.items())
        matched[name]=dict(n=len(clips),**obj)
    return matched


def voice(w,root,parent,extra=True):
    out={};rows={};first={};ids=set();labels=set();manifest={};impl=identity(root)
    controls=load(w/'text/s4-new.json')['meta']
    for cohort,keys in COHORTS.items():
        if not extra and keys in ('N','D'):continue
        scored={k:Counter()for k in ('raw','4B','p20')}
        for key in keys.split():
            recs,drafts=get(w,key);rows[key]=recs;first[key]=drafts
            assert all(z['sha256']not in ids and h(z['expected']) not in labels for z in recs)
            ids.update(z['sha256']for z in recs);labels.update(h(z['expected'])for z in recs)
            info=dict(n=len(recs),source=fingerprint(recs),pcm=fingerprint([z['sha256']for z in recs]),inputs=fingerprint([z['text']for z in drafts]))
            for tag in scored:
                if tag=='raw':items=drafts
                else:
                    doc=result(w,key,tag,recs,drafts)
                    if tag=='4B':assert doc['meta']==controls
                    else:
                        assert doc['meta']['version']=='2.0'
                        info['engine']=doc['meta']['code']
                        if info['engine']!=impl:
                            # Final safety-only overlay. Verify all controls by
                            # their triggering predicate or full replay below.
                            assert doc['meta']['checkpoint']==load(root/'model/generator.json')['checkpoint']
                    info[tag]=doc['results']
                    items=doc['items']
                for a,b,c in zip(recs,drafts,items,strict=True):scored[tag].update(compare(a,b,c))
            manifest[key]=info
        out[cohort]={k:summary(v)for k,v in scored.items()}
    assert len(ids)==len(labels)==sum(len(s)for s in rows.values())
    history=oldproof(parent,rows,first)
    regression={k:Counter() for k in ('raw','p19','4B','p20')}
    for key in ('16','09','08'):
        recs,drafts=rows[key],first[key]
        for tag in regression:
            items=drafts if tag=='raw' else result(w,key,tag,recs,drafts)['items']
            for a,b,c in zip(recs,drafts,items,strict=True):regression[tag].update(compare(a,b,c))
    out['same19']={k:summary(v)for k,v in regression.items()}
    return dict(panels=out,primary=manifest,history=history,control=controls,engine=impl,n=len(ids))


def latency(w):
    outputs={}
    for tag in ('p19','p20','4B'):
        doc=load(w/('latency-'+tag+'.json'))
        assert doc['hash']==fingerprint(doc['rows'])
        for k in ('inputs','order'):assert outputs.setdefault(k,doc[k])==doc[k]
        outputs[tag]=dict(doc['summary'],code=doc['engine']['python'],points=doc['hash'])
        assert doc['summary']['different']==0
    first,second=(load(w/('latency-'+tag+'.json'))['rows']for tag in ('p19','p20'))
    assert len(first)==len(second)
    outputs['wins']=sum(b['end']<a['end']for a,b in zip(first,second,strict=True))
    outputs['saved']=round(100*(1-outputs['p20']['end']['p95']/outputs['p19']['end']['p95']),2)
    return outputs

if __name__=='__main__':
    w,root,parent=map(Path,sys.argv[1:4])
    for section in sys.argv[4:]:
        if section in ('voice','core'):data=voice(w,root,parent,section=='voice')
        else:data={'words':words,'latency':latency,'context':context}[section](w)
        save(w/('summary-'+section+'.json'),data)
        print('verified',section,fingerprint(data),flush=True)
