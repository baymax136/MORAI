"""Recreate the fixed WenetSpeech pause cohorts from the source shards.

Keep the exact index used before the very first ASR run. The index contains
only the parquet row, sampling stratum and dynamics statistic. No audio,
transcription, model prediction or information about the measured errors.
Both discovery and development groups are disjoint from the later blind test.
"""
from collections import Counter
import sys,unicodedata
from pathlib import Path
import pyarrow.parquet as pq
from field19 import PACKS,check,load,save,letters,write_rows,fingerprint

LOCKS={
    'pausedev':'0cc9e0907673295de65549a40c00212b72bfa1187e69c2724b4b7cbdf4c13a5a',
    'pause19':'c3807d8e8b68fbbbea183e73d584c1be4d78606842b0f611d3473850716050b5'
}


def prepare(work,destination):
    index=load(Path(__file__).with_suffix('.json'))
    assert set(index)==set(LOCKS)
    destination.mkdir(parents=True,exist_ok=True)
    for name,registry in index.items():
        records={}
        files={}
        items=[]
        for shard in sorted({row[0] for row in registry}):
            path=files[shard]=work/(shard+'.parquet')
            check(path,PACKS[shard][-1])
            key='utt_id' if shard=='dev' else 'sid'
            records[shard]=pq.read_table(path,columns=['text',key]).to_pylist(),key
        for shard,i,stratum,variation in registry:
            rows,key=records[shard]
            row=rows[i]
            text=unicodedata.normalize('NFKC',row['text'].strip()).replace(' ','')
            items.append(dict(source='WenetSpeech-'+shard,code=row[key],shard=shard,idx=i,expected=text,
                              stratum=stratum,variation=variation))
        write_rows(destination,name,items,files)
        identity=fingerprint([(z['sha256'],z['code'],z['expected']) for z in items])
        assert identity==LOCKS[name],name
        counts=Counter(z['stratum'] for z in items)
        save(destination/name/'summary.json',dict(n=len(items),seconds=sum(z['seconds'] for z in items),
            characters=sum(len(letters(z['expected'])) for z in items),audio=fingerprint([z['sha256'] for z in items]),
            refs=fingerprint([z['expected'] for z in items]),groups={k:counts[k] for k in ('marker','restart','dynamics')},
            rows=identity))


if __name__=='__main__':
    assert __debug__
    prepare(Path(sys.argv[1]),Path(sys.argv[2] if len(sys.argv)>2 else sys.argv[1]))
