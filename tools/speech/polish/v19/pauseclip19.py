"""Select intact same-speaker turns separated by original silence. No ASR-based mining."""
from collections import Counter
from pathlib import Path
import hashlib,re,sys
from field19 import save,load,digest,h,fingerprint,raw,data
from headset19 import protected
from concurrent19 import GUARD

NAMES={'Eval':'hesitatedev','Headset':'hesitate19'}
QUOTAS={'Eval':320,'Headset':1200}


def panel(work,kind):
    obj=load(work/('pool-'+kind+'.json'))
    assert fingerprint(obj['rows'])==obj['key']
    return obj['rows']


def state(work,extras=()):
    known,files,times=protected(work)
    for tag in ['parallel19',*extras]:
        for z in data(work,tag):
            files.add(z['sha256'])
            known.add(h(z['expected']))
            if 'session' in z:
                times[z['session']].append((z['start']-GUARD,z['stop']+GUARD))
    return known,files,times


def claim(work,obj,memory,folder):
    known,files,times=memory
    key=h(obj['expected'])
    a,b=obj['start'],obj['stop']
    intervals=times[obj['session']]
    if key in known or any(a<d and b>c for c,d in intervals):
        return
    with (work/obj['part']/obj['file']).open('rb') as stream:
        stream.seek(2*a)
        pcm=stream.read(2*(b-a))
    assert len(pcm)==2*(b-a) and 7680<=len(pcm)<=24*32000
    code=hashlib.sha256(pcm).hexdigest()
    if code in files:
        return
    assert re.fullmatch(r'[a-zA-Z0-9_@-]+',obj['code'])
    path=folder/(obj['code']+'.pcm')
    if path.is_file():
        assert digest(path)==code
    else:
        path.write_bytes(pcm)
    files.add(code)
    known.add(key)
    intervals.append((a-GUARD,b+GUARD))
    return dict(obj,audio=folder.name+'/'+path.name,sha256=code)


def finish(folder,rows,**extra):
    assert rows
    rows.sort(key=lambda z:h('selector19/'+z['code']))
    meta=dict(total=len(rows),seconds=round(sum(z['seconds'] for z in rows),4),
        sessions=len({r['session'] for r in rows}),speakers=len({r['speaker']for r in rows}),
        manifest=fingerprint(rows),**extra)
    dest=folder/'manifest.json'
    if dest.is_file():
        assert load(dest)==rows
    save(dest,rows)
    save(folder/'summary.json',meta)
    print(folder.name,meta,flush=True)


def select(work,kind):
    name=NAMES[kind]
    folder=work/name
    folder.mkdir(exist_ok=True)
    mem=state(work,('hesitatedev',) if kind=='Headset' else ())
    values=panel(work,kind)
    items=[z for z in values if z['pause'] and (kind=='Eval' or not z['cue'])]
    rows=[]
    people=Counter()
    bands=Counter()
    limit=QUOTAS[kind]
    def band(z):
        return 'long' if z['pauseMs']>=1300 else 'middle' if z['pauseMs']>=820 else 'short'
    # Round-robin over pause lengths. Headset examples with a repair
    # marker are reserved separately for annotation of final intent.
    parts={k:sorted([z for z in items if band(z)==k],key=lambda z:h('gap19/'+z['code']))
            for k in ('long','middle','short')}
    while len(rows)<limit and any(parts.values()):
        for group,q in parts.items():
            while q and len(rows)<limit:
                z=q.pop()
                if people[z['speaker']]>=24:
                    continue
                ready=claim(work,z,mem,folder)
                if ready:
                    rows.append(ready)
                    people[z['speaker']]+=1
                    bands[group]+=1
                    break
    finish(folder,rows,distribution=dict(bands),pool=fingerprint(values))


def check(work,name):
    rows=data(work,name)
    meta=load(work/name/'summary.json')
    assert meta['manifest']==fingerprint(rows)
    for z in rows:
        assert z['expected']==''.join(v['text'] for v in z['turns'])
        assert 0<=z['start']<z['stop'] and len(z['turns'])>=1
        if name in NAMES.values():
            assert z['pause'] and not z['overlap'] and z['pauseMs']>=520 and len(z['turns'])>=2
        with (work/z['part']/z['file']).open('rb') as f:
            f.seek(2*z['start'])
            assert f.read(2*(z['stop']-z['start']))==raw(work,z)
    return meta


if __name__=='__main__':
    assert __debug__
    work,kind=Path(sys.argv[1]),sys.argv[2]
    select(work,kind)
    check(work,NAMES[kind])
