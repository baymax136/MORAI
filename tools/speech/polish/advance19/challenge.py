"""Independent follow-up challenge for natural omissions.

No ASR results, predictions or acoustic posteriors used for sampling.
Prefer naturally rapid speech and stretches without concurrent speakers.
Report separately from the fourth primary comparison.
"""
import sys
from pathlib import Path
from collections import Counter,defaultdict
import unicodedata,re
sys.path.append(str(Path(__file__).resolve().parent))
import reserve
import unheard
from field19 import (digest,data,letters,save,load,write_rows,check,PACKS,
                     raw,h,fingerprint)
from finalspeech19 import FINAL,exclusions,span,ambiguous_ids
import pyarrow.parquet as pq

ALI='fluency19'
WENET='brief19'
MIX=(reserve.MAIN,reserve.RESTART,unheard.NAME)
OLD=('everyday19','decisions19','newspeech19')
TARGETS={'meeting':150,'net0':1400,'net1':1450,'dev':600}
LOCK=reserve.QUALITY


def canonical(rows):
    return sorted(rows,key=lambda z:h('speed-19-'+z['code']))


def select_meeting(w,parent):
    state=reserve.prior(w,parent)
    seen,files,times=state
    for name in MIX:
        for row in data(w,name):
            seen.add(h(row['expected']))
            files.add(row['sha256'])
            if name!=unheard.NAME:
                times[row['session']].append((row['start']-reserve.GUARD,row['stop']+reserve.GUARD))
    choices=canonical(list(reserve.pool(w,state)))
    def key(v):
        speed=len(letters(v['expected']))/v['seconds']
        return (v['overlap']>.08,v['overlap']>.22,v['overlap']>.36,
                speed<5,min(2,int(v['seconds']/8)))
    selected=[]
    speakers,sessions,dist=Counter(),Counter(),Counter()
    dest=w/ALI
    dest.mkdir(exist_ok=True)
    for q in sorted(choices,key=key):
        if speakers[q['speaker']]>=14 or sessions[q['session']]>=24:continue
        z=reserve.claim(w,q,state,dest)
        if not z:continue
        speakers[q['speaker']]+=1
        sessions[q['session']]+=1
        dist[q['category']]+=1
        selected.append(z)
        if len(selected)==1800:break
    assert len(selected)==1800
    reserve.finish(dest,selected,method=digest(Path(__file__)),prior=LOCK,distribution=dict(dist),
                   candidates=fingerprint(choices),selection='pace-voice-19',diagnostic=True)
    assert reserve.check(w,ALI)['total']==1800


def select_internet(w,parent):
    assert digest(w/'quality-lock.json')==LOCK
    seen,used,pcm=exclusions(w,parent)
    for name in (*FINAL,'finaloral19','sessions19','followvoice19','followturn19','followshort19',*OLD,*MIX,ALI):
        for z in data(w,name):
            seen.add(h(z['expected']))
            pcm.add(z['sha256'])
            if 'shard' in z:used.add((z['shard'],z['idx']))
    timeline=defaultdict(list)
    paths={}
    candidates=[]
    for key in TARGETS:
        path=paths[key]=w/(key+'.parquet')
        check(path,PACKS[key][-1])
        id_col='utt_id' if key=='dev' else 'sid'
        rows=pq.read_table(path,columns=[id_col,'text','begin_time','end_time']).to_pylist()
        for i,z in enumerate(rows):
            session,lo,hi,code=span(z)
            if (key,i) in used:
                timeline[session].append((lo,hi))
                continue
            s=unicodedata.normalize('NFKC',z['text'].strip())
            if (1.30<=hi-lo<=16.25 and 5<=len(letters(s))<=94 and h(s) not in seen
                    and re.fullmatch('[一-鿿a-zA-Z0-9 ]+',s)):
                candidates.append((key,i,session,lo,hi,code,s))
    bad=ambiguous_ids(paths['dev'],[z for z in candidates if z[0]=='dev'])
    selected=[]
    stats=Counter()
    def priority(v):
        length=v[4]-v[3]
        rate=len(letters(v[-1]))/length
        return (length<2,rate<5.,h('speed-up-19-'+v[5]))
    for key,i,session,lo,hi,code,s in sorted(candidates,key=priority):
        if (stats[key]>=TARGETS[key] or h(s) in seen or key=='dev' and i in bad
                or any(lo<b and hi>a for a,b in timeline[session])):
            continue
        seen.add(h(s))
        timeline[session].append((lo,hi))
        stats[key]+=1
        selected.append(dict(code=code,shard=key,idx=i,source='WenetSpeech-'+key,
                             category='net' if key.startswith('net') else key,expected=s))
    assert stats==TARGETS,stats
    dest=w/WENET
    if not (dest/'manifest.json').is_file():
        write_rows(w,WENET,selected,paths)
    rows=data(w,WENET)
    assert len(rows)==len(selected)
    for z,obj in zip(rows,selected):
        assert all(z[k]==v for k,v in obj.items())
        assert z['sha256'] not in pcm and len(raw(w,z))==round(z['seconds']*32000)
        pcm.add(z['sha256'])
    summary=dict(total=len(rows),distribution=dict(stats),manifest=fingerprint(rows),
                 prior=LOCK,method=digest(Path(__file__)),diagnostic=True,selection='pace-voice-19',
                 seconds=round(sum(x['seconds'] for x in rows),3),excludedDuplicates=len(bad))
    if (dest/'summary.json').is_file():
        assert load(dest/'summary.json')==summary
    else:
        save(dest/'summary.json',summary)
    print(WENET,summary,flush=True)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Assertions required')
    a,b=map(Path,sys.argv[1:3])
    select_meeting(a,b)
    select_internet(a,b)
