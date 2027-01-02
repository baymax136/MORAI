"""Independent audio confirmation. No decoder, label errors or detector scores used in selection."""
from pathlib import Path
from collections import Counter
import random,sys
import pyarrow.parquet as pq
from field19 import (data,manifest,training,load,save,h,write_rows,check,letters,
                     fingerprint,SEED,wenet,AISHELL)
from bench19 import NEW,DEV
from corpus17 import candidates

RESERVE=['roomcheck19','webcheck19','readcheck19','mixcheck19']


def build(work):
    from written19 import REGISTRIES,authored
    from corpus18 import HISTORY,NEW as previous
    existing=[row for k in NEW+DEV+['pausedev','pause19','speech19','fleurstrain','foreigntrain','aishelltrain']
              for row in data(work,k)]
    existing.extend(r for name in ('read-test',*HISTORY,*previous) for r in manifest(work,name))
    existing.extend(r for j in range(4) for r in manifest(work/'holdout'/str(j),'session17'))
    seen={r['sha256'] for r in existing}
    keys={r.get('code') for r in existing}
    blocked=training(work)|{h(z[k]) for z in existing for k in ('expected','original') if k in z}
    for name in REGISTRIES+['round5/text-revision','dual4']:
        for hashes in load(work/name/'registry.json').values():
            blocked.update(hashes)
    blocked.update(h(z[k]) for z in authored('blind19') for k in ('input','expected'))
    initial=set(blocked)
    # Deliberately overweight longer utterances. Some recording sessions or
    # speakers are shared with the first field trial, never the same clip/label.
    wenet(work,RESERVE[0],['meeting'],blocked,[100,240,860],SEED+87)
    wenet(work,RESERVE[1],['net0','net1'],blocked,[100,240,860],SEED+88)
    file=work/'aishell1.parquet'
    check(file,AISHELL['hash'])
    rows=pq.read_table(file,columns=['text','file_name','duration']).to_pylist()
    order=list(range(len(rows)))
    random.Random(SEED+89).shuffle(order)
    counts=Counter()
    test=[]
    for idx in order:
        z=rows[idx]
        part,person,clip=z['file_name'].split('/')
        assert part=='test'
        text=''.join(z['text'].split())
        if (not 9<=len(text)<=45 or not 2<=z['duration']<=15 or
                counts[person]>=30 or h(text) in blocked):
            continue
        counts[person]+=1
        blocked.add(h(text))
        test.append(dict(source='AISHELL-1',shard='aishell1',idx=idx,expected=text,
                         code=Path(clip).stem,speaker=person))
    assert len(test)==600 and len(counts)==20
    write_rows(work,RESERVE[2],test,{'aishell1':file})
    paths,pool=candidates(work)
    random.Random(SEED+90).shuffle(pool)
    test=[]
    for z in pool:
        if z['code'] in keys or z['group']!='中英混说':
            continue
        ids={h(z[k]) for k in ('expected','original')}
        if ids&blocked:
            continue
        blocked.update(ids)
        test.append(dict(z,source='ASCEND-switch',shard=z['part'],idx=z['num']))
        if len(test)==80:
            break
    assert len(test)==80
    write_rows(work,RESERVE[3],test,paths)
    totals={}
    for name in RESERVE:
        rows=data(work,name)
        for z in rows:
            assert z['sha256'] not in seen and h(z['expected']) not in initial
            seen.add(z['sha256'])
            initial.add(h(z['expected']))
        totals[name]=dict(n=len(rows),seconds=sum(z['seconds'] for z in rows),
                          characters=sum(len(letters(z['expected'])) for z in rows),
                          audio=fingerprint([z['sha256'] for z in rows]),
                          references=fingerprint([z['expected'] for z in rows]),
                          rows=fingerprint([(z['sha256'],z['code'],z['expected']) for z in rows]))
    save(work/'reserve19.json',totals)


if __name__=='__main__':
    assert __debug__
    build(Path(sys.argv[1]))
