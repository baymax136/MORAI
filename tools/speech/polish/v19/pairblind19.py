"""Small supplementary listening comparison. One assistant reviewer.

Sample without reading either output or transcript. Exclude the separate
missing-phrase listening panel. The reviewer is shown only an original
recording and two randomly ordered texts, with neither engine identified.
Characteristic punctuation or style might still reveal a system. The
reviewer helped build the product. This is not a human usability study.

Score the two texts independently on the same two questions. Ties count.
Fidelity 2: preserves the audible meaning and qualifiers. Minor filler
or punctuation differences are harmless. 1: limited error, including
a minor omission. 0: substantive omission, invention, role reversal or
changed condition, name, number, negation or commitment. If the audio
cannot be judged use x for BOTH fidelity entries. Do not consult labels.
Readability 2: readily usable dictation with no distracting repairs needed.
Ignore an absent final period, normal conversational tone and intentional
emphasis. 1: local edits needed. 0: substantial rewrite or unusable text.
Readability does not imply accuracy. No overall subjective winner metric.
"""
from pathlib import Path
import argparse,random,io,wave,base64
from collections import Counter

from field19 import load,digest,data,fingerprint,raw
from earcheck19 import write
from additional19 import PANELS
from score19 import paired_data

SEED=1900642
COUNT=20
HERE=Path(__file__).with_suffix('.json')


def select(args):
    audit=load(args.audit)
    policy=load(args.lock)['policy']
    assert audit['final']==digest(args.lock)
    assert audit['additionalEvaluators']['pairblind19']==digest(Path(__file__))
    ears=load(args.work/'earplan.json')
    from earcheck19 import inventory
    assert ears==inventory(args.work,audit)
    used={z['sha']for z in ears}
    rng=random.Random(SEED)
    slots=[]
    for name in PANELS:
        clips=data(args.work,name)
        assert fingerprint([z['sha256']for z in clips])==audit['reserve']['paired'][name]['audio']
        sites=[i for i,r in enumerate(clips) if 2<=r['seconds']<=11 and r['sha256']not in used]
        rng.shuffle(sites)
        for j,i in enumerate(sites[:COUNT]):
            item=clips[i]
            used.add(item['sha256'])
            slots.append([name,i,item['sha256'],j%2])
    assert len(slots)==3*COUNT and len({z[2]for z in slots})==len(slots)
    rng.shuffle(slots)
    return slots,audit,policy


def prepare(args):
    slots,audit,policy=select(args)
    inputs={}
    proof={}
    rows=[]
    for k in PANELS:
        items,meta=paired_data(args.work,args.version,k)
        src=audit['reserve']['paired'][k]
        assert meta['model']==policy['model'] and meta['files']==policy['files']
        assert meta['script']==policy['evaluators']['bench19'] and meta['inputs']==src['inputs']
        assert meta['predictions']['4B']==src['outputs']['4B']
        inputs[k]=items
        proof[k]=fingerprint(meta)
    for name,i,h,flip in slots:
        value=inputs[name][i]['output']
        texts=[value['auto'],value['4B']]
        rows.append(texts[::-1]if flip else texts)
    record=dict(order=fingerprint(slots),audit=digest(args.audit),model=policy['model'],proof=proof,
                method=digest(Path(__file__)),predictions=fingerprint(rows))
    return slots,record,rows


def show(args):
    slots,record,rows=prepare(args)
    assert record==load(args.work/'pairblind-lock.json')
    out=io.BytesIO()
    with wave.open(out,'wb')as f:
        f.setparams((1,2,16000,0,'NONE',''))
        for n,j in enumerate(args.ids):
            name,i,h,_=slots[j]
            clip=data(args.work,name)[i]
            assert clip['sha256']==h
            if n:
                f.writeframes(bytes(20000))
            f.writeframes(raw(args.work,clip))
            print(j,*rows[j],sep='\t',flush=True)
    print('PCM64'+base64.b64encode(out.getvalue()).decode('ascii'))


def ratings(args,stored):
    slots,proof,rows=prepare(args)
    assert proof==load(args.work/'pairblind-lock.json')
    assert set(stored)=={str(i)for i in range(len(rows))}
    counts={}
    for n,(meta,texts)in enumerate(zip(slots,rows,strict=True)):
        k,_,_,flip=meta
        t=stored[str(n)]
        assert len(t)==4 and all(z in '012x' for z in t)
        assert (t[0]=='x')==(t[2]=='x') and 'x'not in t[1::2]
        if texts[0]==texts[1]:
            assert t[:2]==t[2:]
        scores=[t[:2],t[2:]]
        if flip:
            scores.reverse()
        for name in (k,'all'):
            c=counts.setdefault(name,dict(fidelity=Counter(),readability=Counter(),n=0,equal=0))
            c['n']+=1
            c['equal']+=int(texts[0]==texts[1])
            for j,m in enumerate(('fidelity','readability')):
                a,b=[z[j]for z in scores]
                if a=='x':
                    c[m].update(uncertain=1)
                    continue
                c[m].update(n=1,leftBetter=int(a>b),rightBetter=int(b>a),tie=int(a==b))
                c[m]['auto'+a]+=1
                c[m]['4B'+b]+=1
    return dict(binding=proof,ratings=stored,totals=counts,assistantOnly=True,
          left='auto',right='4B',maskedOrder=True,independentHumanStudy=False,
          qualification='Author participated in development. Style may make system identity apparent.')


if __name__=='__main__':
    assert __debug__
    p=argparse.ArgumentParser()
    for k in ('work','lock','audit'):
        p.add_argument(k,type=Path)
    p.add_argument('action',choices=('prepare','show','seal','verify'))
    p.add_argument('ids',nargs='*',type=int)
    p.add_argument('--version',default='release')
    a=p.parse_args()
    if a.action=='prepare':
        _,record,rows=prepare(a)
        write(a.work/'pairblind-lock.json',record)
        print(len(rows),fingerprint(record))
    elif a.action=='show':
        show(a)
    else:
        if a.action=='seal':
            notes=load(a.work/'pairblind-notes.json')
            report=ratings(a,notes)
            write(a.work/'pairblind.json',report)
        else:
            report=load(HERE)
            assert report==ratings(a,report['ratings'])
        print(report['totals']['all'])
