"""Second blind listening check. Select at most one interval per recording.

A missing substring in an unaided note does not disprove the transcript.
Only the original audio is presented for transcription. The sampling,
match criteria and scores are locked before collecting any notes.
"""
from collections import Counter
from pathlib import Path
import argparse,random,re
from field19 import data,letters,load,save,digest,fingerprint
from blindlisten19 import listen
from score17 import align,omissions,exact_span
from record19 import load_run
from additional19 import PANELS
from arraysets19 import SINGLE

ORDER=(*PANELS,SINGLE)
RNG=19002174
HERE=Path(__file__).with_suffix('.json')


def inventory(work,audit):
    assert audit['additionalEvaluators']['earcheck19']==digest(Path(__file__))
    rand=random.Random(RNG)
    positive=[]
    negative=[]
    for panel in ORDER:
        clips=data(work,panel)
        control=(audit['rooms']['paired'][panel] if panel==SINGLE else audit['reserve']['paired'][panel])
        trace=load_run(work,panel,'whole')
        assert trace['source']==control['audio']
        assert fingerprint([z['heard'] for z in trace['rows']])==control['observations']
        for idx,(row,draft) in enumerate(zip(clips,trace['rows'],strict=True)):
            ref,x=letters(row['expected']),letters(draft['heard'][0])
            d,p,_=align(ref,x)
            gaps=[(a,b) for a,b in omissions(p) if re.fullmatch('[一-鿿]+',ref[a:b])]
            if gaps:
                a,b=rand.choice(gaps)
                role='gap'
            elif d==0 and re.fullmatch('[一-鿿]{10,80}',ref):
                width=rand.choice([2,2,3,4])
                a=rand.randrange(len(ref)-width+1)
                b=a+width
                if ref.count(ref[a:b])!=1:
                    continue
                role='intact'
            else:
                continue
            ms=round(row['seconds']*1000)
            center=round((a+b)*ms/(2*len(ref)))
            duration=min(ms,6600)
            start=min(max(0,center-duration//2),ms-duration)
            (positive if gaps else negative).append(dict(panel=panel,row=idx,role=role,sha=row['sha256'],
                        interval=[a,b],ms=[start,start+duration]))
    rand.shuffle(positive)
    rand.shuffle(negative)
    items=positive[:108]+negative[:32]
    assert len(set(z['sha'] for z in items))==len(items)
    rand.shuffle(items)
    return items


def write(path,doc):
    if path.is_file():
        assert load(path)==doc
    else:
        save(path,doc)


def bind(work,rows,audit,notes):
    assert set(notes)=={str(i) for i in range(len(rows))}
    clips={k:data(work,k) for k in ORDER}
    raw={k:load_run(work,k,'whole')['rows'] for k in ORDER}
    flags=[]
    for i,z in enumerate(rows):
        tag,j=z['panel'],z['row']
        src=letters(clips[tag][j]['expected'])
        x=letters(raw[tag][j]['heard'][0])
        a,b=z['interval']
        note=letters(notes[str(i)])
        at=align(src,note)[1]
        cue=src[a:b]
        seen=exact_span(at,a,b)
        touching=seen and ((a>0 and at[a-1]==at[a]-1 and at[a-1]>=0) or
                            (b<len(src) and at[b]==at[b-1]+1))
        unique=src.count(cue)==1 and (z['role']=='intact' or cue not in x)
        flags.append(dict(literal=cue in note,placed=seen,strict=bool(touching and unique)))
    return dict(audit=digest(audit),order=fingerprint(rows),source=fingerprint(notes),
                flags=flags,n=len(rows),assistantOnly=True)


def report(work,rows,args):
    from score19 import paired_data
    flags=load(HERE)
    assert flags['audit']==digest(args.audit)
    assert flags['order']==fingerprint(rows) and flags['n']==len(rows)
    groups={}
    paired={}
    proof={}
    for tag in ORDER:
        paired[tag],proof[tag]=paired_data(work,args.version,tag)
        assert proof[tag]['model']==args.checkpoint
    for event,note in zip(rows,flags['flags'],strict=True):
        case=paired[event['panel']][event['row']]
        ref=letters(case['expected'])
        a,b=event['interval']
        h=case['audit']
        by=groups.setdefault(event['role'],{})
        for category in ('all','literal','placed','strict'):
            if category!='all' and not note[category]:
                continue
            stats=by.setdefault(category,Counter())
            stats.update(n=1,triggeredClip=int(bool(h.get('possibleMulti'))),
                         markedClip=int(bool(h.get('reviewMs'))),manualClip=int(bool(h.get('manual'))))
            for engine,result in case['output'].items():
                aligned=align(ref,letters(result))[1]
                stats[engine]+=int(exact_span(aligned,a,b))
    write(args.output,dict(tables=groups,flags=digest(HERE),policy=digest(Path(__file__)),
                           sources=proof,assistantOnly=True))
    print(groups)


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('Assertions required')
    p=argparse.ArgumentParser()
    p.add_argument('work',type=Path)
    p.add_argument('lock',type=Path)
    p.add_argument('audit',type=Path)
    p.add_argument('action',choices=('plan','listen','seal','report'))
    p.add_argument('numbers',nargs='*',type=int)
    p.add_argument('--version',default='release')
    p.add_argument('--output',type=Path)
    a=p.parse_args()
    audit=load(a.audit)
    assert digest(a.lock)==audit['final']
    a.checkpoint=load(a.lock)['policy']['model']
    items=inventory(a.work,audit)
    if a.action=='plan':
        write(a.work/'earplan.json',items)
        print(len(items),fingerprint(items))
    elif a.action=='listen':
        print(listen(a.work,items,a.numbers))
    elif a.action=='seal':
        write(a.work/'earflags.json',bind(a.work,items,a.audit,load(a.work/'earnotes.json')))
    elif a.action=='report':
        report(a.work,items,a)

