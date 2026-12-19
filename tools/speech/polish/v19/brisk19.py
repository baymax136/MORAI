"""Fast unmodified speech. Select on duration and reference script before decoding."""
import random,re,sys,unicodedata
from pathlib import Path
import pyarrow.parquet as pq

from field19 import (h,training,load,write_rows as build,save,letters,SEED,data,manifest,
                     check,PACKS,TRAIN,DEV,NEW,fingerprint)

def prepare(work):
    records=[row for k in TRAIN+DEV+NEW+('archive','fardev','hall19','overlap19','switchdev','switch19',
                                         'aishelltrain','fleurstrain','foreigntrain') for row in data(work,k)]
    records.extend(row for j in range(4) for row in manifest(work/'holdout'/str(j),'session17'))
    deny=training(work)|{h(row[k]) for row in records for k in ('expected','original') if k in row}
    hashes={row['sha256'] for row in records}
    for k in ('text-context','text-revision','round2/text-revision','round3/text-revision'):
        for keys in load(work/k/'registry.json').values():
            deny.update(keys)
    groups={'briskdev':[('dev',1100)],'brisk19':[('meeting',260),('net0',760),('net1',680)]}
    rng=random.Random(SEED+13)
    for panel,spec in groups.items():
        items=[]
        files={}
        for name,count in spec:
            file=files[name]=work/(name+'.parquet')
            check(file,PACKS[name][-1])
            key='utt_id' if name=='dev' else 'sid'
            meta=pq.read_table(file,columns=['text','begin_time','end_time',key]).to_pylist()
            candidates=[]
            for i,row in enumerate(meta):
                text=unicodedata.normalize('NFKC',row['text'].strip()).replace(' ','')
                length=row['end_time']-row['begin_time']
                if (not re.fullmatch('[一-鿿]{14,93}',text) or not 1.9<=length<=18.
                        or len(text)/length<5.3 or h(text) in deny):
                    continue
                candidates.append(dict(source='WenetSpeech-'+name,code=row[key],shard=name,idx=i,expected=text))
            rng.shuffle(candidates)
            print(panel,name,len(candidates),count,flush=True)
            for r in candidates:
                if h(r['expected']) in deny:
                    continue
                items.append(r)
                deny.add(h(r['expected']))
                count-=1
                if not count:
                    break
            assert count==0,count
        rng.shuffle(items)
        build(work,panel,items,files)
        for row in items:
            assert row['sha256'] not in hashes and len(letters(row['expected']))/row['seconds']>5.25
            hashes.add(row['sha256'])
        save(work/panel/'summary.json',dict(n=len(items),seconds=sum(z['seconds'] for z in items),
             characters=sum(len(letters(z['expected'])) for z in items),audio=fingerprint([z['sha256'] for z in items]),
             refs=fingerprint([z['expected'] for z in items]),
             rows=fingerprint([(z['sha256'],z['code'],z['expected']) for z in items])))

if __name__=='__main__':
    assert __debug__
    prepare(Path(sys.argv[1]))
