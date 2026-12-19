"""Previously unused ASCEND code-switching turns. Split before listening."""
from pathlib import Path
import random,sys
from corpus17 import candidates,training,HELD,manifest
from corpus18 import HISTORY,NEW as previous
from field19 import data,TRAIN,DEV,NEW,h,write_rows,save,fingerprint,SEED,letters

EXTRA=('switch19',)


def select(work):
    base=[z for panel in tuple(HISTORY)+previous for z in manifest(work,panel)]
    base.extend(z for i in range(4) for z in manifest(work/'holdout'/str(i),'session17'))
    deny=training(work)|{h(row[k]) for row in base for k in ('original','expected') if k in row}
    existing=[row for tag in TRAIN+DEV+NEW+('fleurstrain',) for row in data(work,tag)]
    deny.update(h(row['expected']) for row in existing)
    wave={row['sha256'] for row in existing+base}
    ids={a['code'] for a in base}
    paths,rows=candidates(work)
    random.Random(SEED+5).shuffle(rows)
    eligible=[]
    for row in rows:
        if row['group']!='中英混说' or row['code'] in ids or {h(row[k]) for k in ('original','expected')}&deny:
            continue
        eligible.append(dict(row,source='ASCEND-switch',shard=row['part'],idx=row['num']))
        deny.update(h(row[k]) for k in ('original','expected'))
    assert len(eligible)>=620
    result={}
    for name,part in [('switch19',eligible[:500]),('switchdev',eligible[500:620])]:
        write_rows(work,name,part,paths)
        assert not wave.intersection(z['sha256'] for z in part)
        wave.update(z['sha256'] for z in part)
        result[name]=dict(n=len(part),seconds=sum(z['seconds'] for z in part),letters=sum(len(letters(z['expected'])) for z in part),
                    audio=fingerprint([z['sha256'] for z in part]),refs=fingerprint([z['expected'] for z in part]),
                    rows=fingerprint([(z['sha256'],z['code'],z['expected']) for z in part]))
    save(work/'switch19.json',result)


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('Assertions required')
    select(Path(sys.argv[1]))
