"""Masked-order assistant listening study. No independent human reviewers.

Select before reading any polished output. Evaluate the audible recording,
without the reference. A text shared by several systems is presented once.
Order is shuffled independently for each item. Writing style may unmask a
system. Report uniform and disfluency-enriched groups separately.

Fidelity 2 = audible meaning and qualifiers intact, allowing nonsemantic
fillers or punctuation. 1 = limited local loss. 0 = substantive error,
invention or changed name, amount, negation, speaker, condition or intention.
Use x for ALL fidelity entries when speech cannot be judged reliably.
Readability 2 = ready to use, including conversational style. 1 = local
editing needed. 0 = substantial rewrite required or unusable. Do not use
readability to decide accuracy. Keep all ties.
"""
from pathlib import Path
from itertools import combinations
from collections import Counter
import argparse,re,random
from field19 import fingerprint,digest,load,save
from trialgate19 import parser,guard,first,paired,once,ROOMS
from blindlisten19 import listen
import listenpanel19 as ears

SEED=1909326
PER_GROUP=24
SYSTEMS=('auto','readable','1.8','4B')
SCRIPT=Path(__file__).resolve()
TICKET='masked-proof.json'
SAMPLES='masked-items.json'
RANK='masked-ratings.json'


def draw(a,lock,proof):
    ear=ears.inventory(a,lock,proof)
    assert ear==load(a.work/(ears.PLAN+'.json'))
    seen=ears.flow(a.work)|{z['sha'] for z in ear['items']}
    rng=random.Random(SEED)
    slots=[]
    for k in ROOMS:
        clips,obs=first(a.work,k,lock,proof)
        for kind in ('uniform','enriched'):
            pool=[j for j,r in enumerate(clips)if r['sha256']not in seen and 2.2<=r['seconds']<=11.5]
            if kind=='enriched':
                pool=[i for i in pool if re.search(r'嗯|呃|不是|不对|说错|还是|[，,]就是|([一-鿿]{1,6})[，,]?\1',obs[i][0])]
            rng.shuffle(pool)
            for j in pool[:PER_GROUP]:
                r=clips[j]
                slots.append(dict(panel=k,row=j,sha=r['sha256'],group=kind,ms=[0,round(1000*r['seconds'])]))
                seen.add(r['sha256'])
    rng.shuffle(slots)
    return slots


def prepare(a,lock,proof):
    items=draw(a,lock,proof)
    responses={}
    checks={}
    for k in ROOMS:
        rows,info=paired(a,k,lock,proof)
        path=a.work/'oral'/(a.version+'-readable')/(k+'.json')
        packet=load(path)
        assert packet['checkpoint']==lock['model'] and packet['model']==lock['files']
        assert packet['script']==lock['evaluators']['styles19.py']
        assert packet['source']==info['predictions']['auto']
        assert packet['audio']==info['audio']and packet['prompt']==info['inputs']
        assert len(packet['items'])==len(rows) and fingerprint(packet['items'])==packet['outputs']
        responses[k]=[dict(z['output'],readable=y)for z,y in zip(rows,packet['items'],strict=True)]
        checks[k]=[fingerprint(info),digest(path)]
    rng=random.Random(SEED+29)
    trial=[]
    for z in items:
        y=responses[z['panel']][z['row']]
        # Exact duplicates share one rating. Prevent the reviewer from
        # estimating the most common answer by reading the same text twice.
        view=list(dict.fromkeys(y[k]for k in SYSTEMS))
        rng.shuffle(view)
        trial.append(dict(clip=z,texts=view,codes={k:view.index(y[k])for k in SYSTEMS}))
    return trial,dict(algorithm=digest(SCRIPT),n=len(items),order=fingerprint(items),
                     source=checks,lock=digest(a.lock),binding=fingerprint(trial),
                     assistantOnly=True,maskedOrder=True,independentHumanReview=False)


def show(a,trial):
    for i in a.ids:
        print(i,*trial[i]['texts'],sep='\t')
    print('PCM64'+listen(a.work,[u['clip']for u in trial],a.ids))


def ratings(trial,notes):
    assert set(notes)==set(map(str,range(len(trial))))
    tables={}
    for i,t in enumerate(trial):
        score=notes[str(i)]
        assert isinstance(score,str) and len(score)==2*len(t['texts']),i
        assert all(c in '012'for c in score[1::2]),i
        marks=score[::2]
        assert set(marks)=={'x'}or all(c in '012'for c in marks),i
        clip=t['clip']
        for subset in ('all',clip['group'],clip['panel']+'/'+clip['group']):
            c=tables.setdefault(subset,dict(n=0,identical=0,systems={},pairs={}))
            c['n']+=1
            c['identical']+=int(len(t['texts'])==1)
            for n,metric in enumerate(('fidelity','readability')):
                m={k:score[2*t['codes'][k]+n]for k in SYSTEMS}
                for name,value in m.items():
                    c['systems'].setdefault(name,Counter())[metric+value]+=1
                for left,right in combinations(SYSTEMS,2):
                    p=c['pairs'].setdefault(left+'/'+right,Counter())
                    l,r=m[left],m[right]
                    key='Uncertain' if l=='x' else 'Left' if l>r else 'Right' if l<r else 'Tie'
                    p[metric+key]+=1
    return tables


def run(a):
    lock,proof=guard(a)
    if a.mode=='show':
        trial=load(a.work/SAMPLES)
        ticket=load(a.work/TICKET)
        assert ticket['lock']==digest(a.lock) and ticket['binding']==fingerprint(trial)
        return show(a,trial)
    trial,ticket=prepare(a,lock,proof)
    once(a.work/SAMPLES,trial)
    once(a.work/TICKET,ticket)
    if a.mode=='plan':
        print(ticket['n'],ticket['binding'])
        return
    votes=load(a.work/RANK)
    doc=dict(binding=ticket,ratings=fingerprint(votes),results=ratings(trial,votes))
    once(a.output,doc)
    print(digest(a.output),doc['results']['all']['pairs'])


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Assertions required')
    p=argparse.ArgumentParser()
    parser(p)
    p.add_argument('mode',choices=['plan','show','seal'])
    p.add_argument('ids',nargs='*',type=int)
    run(p.parse_args())
