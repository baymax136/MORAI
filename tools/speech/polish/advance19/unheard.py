"""Fourth WenetSpeech reserve. Distinct keys, non-intersecting intervals and PCM.

Labels or ASR are never consulted for quality-based selection. Duration and
text length are inclusion criteria. The primary trial stays intact.
"""
from pathlib import Path
from collections import Counter,defaultdict
import re,sys,unicodedata
import pyarrow.parquet as pq
sys.path.append(str(Path(__file__).resolve().parent))
from reserve import QUALITY,MAIN,RESTART
from field19 import data,write_rows,digest,h,letters,fingerprint,check,save,load,raw,PACKS
from finalspeech19 import FINAL,exclusions,span,ambiguous_ids

QUOTAS={'meeting':60,'net0':580,'net1':600,'dev':460}
NAME='newsample19'


def freeze(work,parent):
    assert digest(work/'quality-lock.json')==QUALITY
    refs,used,pcm=exclusions(work,parent)
    for name in [*FINAL,'finaloral19','sessions19','followvoice19','followturn19','followshort19','everyday19','decisions19','newspeech19',MAIN,RESTART]:
        for z in data(work,name):
            refs.add(h(z['expected']))
            pcm.add(z['sha256'])
            if 'shard' in z:used.add((z['shard'],z['idx']))
    timeline=defaultdict(list)
    pack={}
    paths={}
    for key in QUOTAS:
        path=paths[key]=work/(key+'.parquet')
        check(path,PACKS[key][-1])
        code='utt_id' if key=='dev' else 'sid'
        pack[key]=pq.read_table(path,columns=[code,'text','begin_time','end_time']).to_pylist()
        for i,z in enumerate(pack[key]):
            if (key,i) in used:
                session,lo,hi,_=span(z)
                timeline[session].append((lo,hi))
    candidates=[]
    for key,n in QUOTAS.items():
        for i,z in enumerate(pack[key]):
            session,lo,hi,code=span(z)
            s=unicodedata.normalize('NFKC',z['text'].strip())
            if ((key,i) not in used and 1.5<=hi-lo<=16.25 and
                    5<=len(letters(s))<=94 and h(s) not in refs and
                    re.fullmatch('[一-鿿a-zA-Z0-9 ]+',s)):
                candidates.append((key,i,session,lo,hi,code,s))
    bad=ambiguous_ids(paths['dev'],[r for r in candidates if r[0]=='dev'])
    selected=[]
    stats=Counter()
    for key,i,session,lo,hi,code,s in sorted(candidates,key=lambda r:h('recording-4-1904-'+r[5])):
        if (stats[key]>=QUOTAS[key] or h(s) in refs or key=='dev' and i in bad
            or any(lo<b and hi>a for a,b in timeline[session])):
            continue
        refs.add(h(s))
        timeline[session].append((lo,hi))
        stats[key]+=1
        selected.append(dict(code=code,shard=key,idx=i,source='WenetSpeech-'+key,
                             category='net' if key.startswith('net') else key,expected=s))
    path=work/NAME
    if not (path/'manifest.json').is_file():
        write_rows(work,NAME,selected,paths)
    rows=data(work,NAME)
    assert [{k:z[k] for k in ('code','shard','idx','source','category','expected')}
            for z in rows]==[{k:z[k] for k in ('code','shard','idx','source','category','expected')}
                              for z in selected]
    for z in rows:
        assert z['sha256'] not in pcm and len(raw(work,z))==round(z['seconds']*32000)
        pcm.add(z['sha256'])
    summary=dict(total=len(rows),distribution=dict(stats),manifest=fingerprint(rows),
        prior=QUALITY,method=digest(Path(__file__)),
        seconds=round(sum(x['seconds'] for x in rows),3),excludedDuplicates=len(bad))
    if (path/'summary.json').is_file():
        assert load(path/'summary.json')==summary
    else:
        save(path/'summary.json',summary)
    print(summary)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Assertions required')
    freeze(*map(Path,sys.argv[1:3]))
