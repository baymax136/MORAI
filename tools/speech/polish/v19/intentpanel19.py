"""Reference-first coding for an unseen set of real self-repairs.

Keep ambiguous cases and controls. Every explicit retirement needs a final
proposition and the retired alternative. Required anchors include conditions,
roles and qualifiers where relevant. Count cases where Qwen already chose the
final form separately. All labels precede access to the relevant outputs.
"""
import argparse,re
from pathlib import Path
from collections import Counter
from field19 import digest,fingerprint,load,h,letters
from trialgate19 import guard,parser,paired,source,once,revisions
from realintent19 import outcome
from freshintent19 import NAME
from blindlisten19 import listen
from score19 import no_fillers

SCRIPT=Path(__file__).resolve()
SYSTEMS=('Qwen','1.8','auto','1.8-explicit','explicit','readable','4B')
BEFORE={'1.8-explicit':'1.8','explicit':'auto','readable':'auto'}


def screen(clips,a):
    notes=load(a.work/'intent-last-notes.json')
    assert set(notes)==set(map(str,range(len(clips))))
    cases=[]
    for i,clip in enumerate(clips):
        value=notes[str(i)]
        row=dict(id=i,ref=h(clip['expected']),pcm=clip['sha256'])
        if isinstance(value,str):
            assert value in ('hold','ambiguous')
            row['group']=value
        else:
            win,old=value
            assert win and old and all(type(z)is list for z in value)
            assert all(type(p)is str and 0<len(p)<=96 and not re.search(p,'') for p in win+old)
            row.update(group='repair',required=win,obsolete=old)
            assert outcome(clip['expected'],row)==(True,True),(i,value)
        cases.append(row)
    return dict(lock=digest(a.lock),script=digest(SCRIPT),notes=fingerprint(notes),cases=cases,
             assistantOnly=True,order=fingerprint([r['sha256']for r in clips]))


def run(a):
    lock,proof=guard(a)
    clips=source(a.work,NAME,lock)
    if a.mode=='list':
        for j in range(a.first,min(a.first+a.count,len(clips))):print(j,clips[j]['expected'])
        return
    if a.mode=='listen':
        bank=[dict(panel=NAME,row=i,ms=[0,round(1000*r['seconds'])])for i,r in enumerate(clips)]
        print(listen(a.work,bank,a.ids))
        return
    labels=screen(clips,a)
    path=a.work/'intent-last-labels.json'
    once(path,labels)
    counts=Counter(r['group']for r in labels['cases'])
    if a.mode=='seal':
        print('sealed',dict(counts),digest(path))
        return
    assert a.tag and digest(path)==a.tag
    rows,info=paired(a,NAME,lock,proof)
    pre,provenance=revisions(a,NAME,info,lock)
    scores={tag:Counter()for tag in SYSTEMS}
    cases=[]
    for i,(clip,code,row) in enumerate(zip(clips,labels['cases'],rows,strict=True)):
        assert code['id']==i and code['ref']==h(row['expected']) and code['pcm']==clip['sha256']
        group=code['group']
        inputs=dict(row['output'],**{k:v[i]for k,v in pre.items()})
        raw=inputs['Qwen']
        evidence={}
        if group=='repair':
            assert outcome(row['expected'],code)==(True,True)
            have,retired=outcome(raw,code)
        for k,s in scores.items():
            out=inputs[k]
            src=inputs[BEFORE.get(k,'Qwen')]
            same=letters(out)==letters(raw)
            kept=letters(out)==letters(src)
            s.update(n=1,changed=int(not same),stageChange=int(not kept))
            e=dict(unchanged=same,stageIntact=kept)
            if group=='repair':
                got,old=outcome(out,code)
                resolved=got and not old
                both=have and retired
                start=have and not retired
                s.update(repairs=1,required=int(got),bothAtInput=int(both),resolved=int(resolved),
                    fromBoth=int(both and resolved),lostRequired=int(have and not got),keptBoth=int(got and old),
                    alreadyFinal=int(start),afterEdit=int(resolved and not same),editedUnresolved=int(not same and not resolved),
                    newResolution=int(not start and resolved),lostResolution=int(start and not resolved))
                e.update(required=got,obsolete=old,resolved=resolved)
            else:
                s[group]+=1
                s[group+'Unchanged']+=int(same)
                s[group+'StageIntact']+=int(kept)
                s[group+'NoFillerChange']+=int(no_fillers(src)==no_fillers(out))
            evidence[k]=e
        cases.append(dict(id=i,group=group,systems=evidence))
    once(a.output,dict(lock=digest(a.lock),labels=digest(path),method=digest(SCRIPT),inputs=info,
          previews=provenance,counts=counts,systems=scores,cases=cases,assistantOnly=True))
    print(dict(counts))
    for k,s in scores.items():
        print(k,s['resolved'],s['fromBoth'],s['lostRequired'],s['holdStageIntact'],s['ambiguousStageIntact'])


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Assertions required')
    p=argparse.ArgumentParser()
    parser(p)
    p.add_argument('mode',choices=['list','listen','seal','score'])
    p.add_argument('ids',nargs='*',type=int)
    p.add_argument('--tag')
    p.add_argument('--first',type=int,default=0)
    p.add_argument('--count',type=int,default=36)
    run(p.parse_args())
