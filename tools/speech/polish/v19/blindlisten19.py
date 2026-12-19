"""Secondary listening check after the inference freeze.

Only public, unmodified waveform excerpts enter the listening prompt. The
assistant transcribes an excerpt before seeing either transcript, the system
predictions or its control status. A positive means a *literal* match in a
short listening note; a negative never means that the word was unspoken.
"""
from collections import Counter
from pathlib import Path
import base64,io,random,re,sys,wave
from field19 import data,raw,letters,load,save,digest,fingerprint
from record19 import load_run
from score17 import align,omissions,exact_span
from reserve19 import RESERVE

ORDER=(*RESERVE,'array19')
RNG=19001271
HERE=Path(__file__).with_suffix('.json')


def inventory(work):
    rand=random.Random(RNG)
    lock=load(work/'lock19.json')
    rows=[]
    for panel in ORDER:
        source=data(work,panel)
        pred=load_run(work,panel,'whole')
        assert pred['source']==lock['data']['audio'][panel]['pcm']
        negative=[]
        for j,(z,v) in enumerate(zip(source,pred['rows'],strict=True)):
            ref,x=letters(z['expected']),letters(v['heard'][0])
            d,p,_=align(ref,x)
            def emit(k,a,b):
                ms=round(z['seconds']*1000)
                center=round((a+b)*ms/(2*len(ref)))
                cut=min(ms,6000)
                at=min(max(0,center-cut//2),ms-cut)
                return dict(panel=panel,row=j,interval=[a,b],role=k,ms=[at,at+cut],sha=z['sha256'])
            for a,b in omissions(p):
                if re.fullmatch('[一-鿿]+',ref[a:b]):
                    rows.append(emit('gap',a,b))
            if d==0 and re.fullmatch('[一-鿿]{10,80}',ref):
                width=rand.choice([2,2,3,4])
                a=rand.randrange(len(ref)-width+1)
                if ref.count(ref[a:a+width])==1:
                    negative.append(emit('intact',a,a+width))
        rand.shuffle(negative)
        rows.extend(negative[:{'roomcheck19':9,'webcheck19':5,'readcheck19':3,'mixcheck19':2,'array19':9}[panel]])
    rand.shuffle(rows)
    return rows


def listen(work,items,ids):
    out=io.BytesIO()
    with wave.open(out,'wb') as f:
        f.setparams((1,2,16000,0,'NONE',''))
        for k,idx in enumerate(ids):
            z=items[idx]
            pcm=raw(work,data(work,z['panel'])[z['row']])
            if k:
                f.writeframes(bytes(17280))
            a,b=z['ms']
            f.writeframes(pcm[a*32:b*32])
    return base64.b64encode(out.getvalue()).decode('ascii')


def seal(work,rows):
    notes=load(work/'blindnotes.json')
    assert {int(k) for k in notes}==set(range(len(rows)))
    cases=[]
    for idx,z in enumerate(rows):
        r=data(work,z['panel'])[z['row']]
        src=letters(r['expected'])
        x=load_run(work,z['panel'],'whole')['rows'][z['row']]['heard'][0]
        note=letters(notes[str(idx)])
        at=align(src,note)[1]
        a,b=z['interval']
        cue=src[a:b]
        seen=bool(at and exact_span(at,a,b))
        adjacent=seen and ((a>0 and at[a-1]==at[a]-1 and at[a-1]>=0) or
                            (b<len(at) and at[b]==at[b-1]+1))
        unique=src.count(cue)==1 and (z['role']=='intact' or cue not in letters(x))
        cases.append(dict(literal=cue in note,placed=seen,adjacent=adjacent,unique=unique,
                          strict=bool(adjacent and unique)))
    proof=dict(version='1.9',lock=digest(work/'lock19.json'),order=fingerprint(rows),n=len(rows),
               source=fingerprint(notes),flags=cases)
    file=work/'blindlisten19.json'
    if file.exists():
        assert load(file)==proof
    else:
        save(file,proof)
    for label in ('gap','intact'):
        print(label,Counter(k for z,q in zip(rows,cases) if z['role']==label for k,v in q.items() if v))


def report(work,version,rows,path):
    from score19 import paired_data
    proof=load(HERE)
    assert proof['order']==fingerprint(rows) and proof['n']==len(rows)
    assert proof['lock']==digest(work/'lock19.json')
    tables={}; arms={}; sources={}
    for p in ORDER:
        arms[p],sources[p]=paired_data(work,version,p)
    for event,note in zip(rows,proof['flags'],strict=True):
        panel=event['panel']
        row=arms[panel][event['row']]
        ref=letters(row['expected'])
        a,b=event['interval']
        h=row['audit']
        for label in ('all','strict','literal','placed','unique','adjacent'):
            if label!='all' and not note[label]:
                continue
            arm='confirmation' if panel in RESERVE else 'array'
            out=tables.setdefault(arm,{}).setdefault(event['role'],{}).setdefault(label,Counter())
            out.update(n=1,manualClip=int(bool(h.get('manual') and h.get('reviewMs'))),
                       markedClip=int(bool(h.get('reviewMs'))),triggerClip=int(bool(h.get('possibleMulti'))))
            for name,txt in row['output'].items():
                aligned=align(ref,letters(txt))[1]
                out[name]+=int(exact_span(aligned,a,b))
    save(path,dict(tables=tables,sources=sources,flags=digest(HERE),method=digest(Path(__file__))))
    for k,v in tables.items():
        for t,q in v.items():
            print(k,t,'all',q['all'],'strict',q.get('strict'))


if __name__=='__main__':
    assert __debug__
    folder=Path(sys.argv[1])
    task=sys.argv[2]
    if task=='plan':
        cases=inventory(folder)
        save(folder/'blindplan.json',cases)
        print(len(cases),fingerprint(cases))
    elif task=='listen':
        print(listen(folder,load(folder/'blindplan.json'),map(int,sys.argv[3:])))
    elif task=='seal':
        seal(folder,inventory(folder))
    elif task=='report':
        report(folder,sys.argv[3],inventory(folder),Path(sys.argv[4]))
