"""Build extra paired ASR supervision. Training speakers only. Never load the personal recording."""
from pathlib import Path
from collections import Counter
from hashlib import sha256
import random, sys, json
import pyarrow.parquet as pq
from harvest import pcm
from conversations import BLOCKS
from fieldtalk import HELD
from labels11 import EXTRA

def prepare(work,n):
    src=work/f'conversation-{n}.parquet'
    if sha256(src.read_bytes()).hexdigest()!=BLOCKS[n][1]:raise ValueError(src)
    table=pq.read_table(src)
    root=work/f'live{n}'
    pool=json.loads((root/'pool.json').read_text('utf8'))
    skip={r['code'] for r in json.loads((root/'manifest.json').read_text('utf8'))}|set(EXTRA)
    ids=sorted(k for k,r in pool.items() if k not in skip and r['speaker'] not in HELD and 1.35<=r['seconds']<=10)
    random.Random(143323+n).shuffle(ids)
    folder=work/f'mine{n}'
    folder.mkdir(exist_ok=True)
    data=[]
    for k in ids[:240]:
        source=table.slice(int(k.split('-')[1]),1).to_pylist()[0]
        assert source['original_speaker_id']==pool[k]['speaker']
        data.append(dict(pool[k],sha256=pcm(source,folder/(k+'.pcm'))))
    (folder/'manifest.json').write_text(json.dumps(data,ensure_ascii=False),'utf8')
    print(len(data),Counter(x['speaker'] for x in data),round(sum(x['seconds'] for x in data)),flush=True)

if __name__=='__main__':prepare(Path(sys.argv[1]),int(sys.argv[2]))
