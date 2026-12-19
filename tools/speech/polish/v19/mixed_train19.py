"""Teach the reader to distinguish code-switching from dropped Mandarin syllables."""
import sys,re,random
from pathlib import Path
from field19 import (write_rows,data,h,TRAIN,DEV,NEW,SEED,blocked,check,BLOCKS,HELD,pq)
from corpus17 import manifest
from corpus18 import HISTORY,NEW as past


def prepare(work):
    used=[row for k in TRAIN+DEV+NEW+('switch19','switchdev','fleurstrain') for row in data(work,k)]
    used.extend(row for k in tuple(HISTORY)+past for row in manifest(work,k))
    used.extend(z for i in range(4) for z in manifest(work/'holdout'/str(i),'session17'))
    deny={h(r[field]) for r in used for field in ('expected','original') if field in r}
    hashes={r['sha256'] for r in used}
    skip=blocked()|{r['code'] for r in used}
    path={}
    rows=[]
    rng=random.Random(SEED+6)
    en=[]
    for j,(_,key) in enumerate(BLOCKS):
        part=f'H{j}-'
        f=path[part]=work/f'conversation-{j}.parquet'
        check(f,key)
        source=pq.read_table(f,columns=['original_speaker_id','language','duration','transcription'])
        for i,a in enumerate(source.to_pylist()):
            code=part+str(i)
            if (a['original_speaker_id'] in HELD or a['language'] not in ('mixed','en') or
                    not 1.25<=a['duration']<=16 or code in skip):
                continue
            s=' '.join(a['transcription'].split())
            if (not re.fullmatch(r"[一-鿿A-Za-z '’-]{5,156}",s) or not re.search('[a-zA-Z]',s)
                    or h(s) in deny or h(re.sub('[嗯呃]','',s)) in deny):
                continue
            deny.add(h(s))
            out=en if a['language']=='en' else rows
            out.append(dict(source='ASCEND-train-'+a['language'],code=code,shard=part,idx=i,
                            expected=s,speaker=a['original_speaker_id']))
    rng.shuffle(en)
    rows+=en[:295]
    rng.shuffle(rows)
    write_rows(work,'foreigntrain',rows,path)
    assert not hashes.intersection(z['sha256'] for z in rows)
    assert not {z['speaker'] for z in rows}&{z['speaker'] for z in data(work,'switch19')}


if __name__=='__main__':
    assert __debug__
    prepare(Path(sys.argv[1]))
