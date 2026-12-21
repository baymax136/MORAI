"""Additional conversational evaluation after freezing 2.0. Sampling excludes
the two historical WenetSpeech orderings and every existing evaluation label here.
Shares source meetings; do not claim speaker or meeting independence."""
import sys,random,re,unicodedata
from pathlib import Path
from field19 import SEED,h,load,letters,wenet
import pyarrow.parquet as pq

def previous(w,part,order,quota):
    pools=[[],[],[]]
    rows=pq.read_table(w/(part+'.parquet'),columns=['text','begin_time','end_time'])
    for a in rows.to_pylist():
        s=unicodedata.normalize('NFKC',a['text'].strip())
        if (1.6<=a['end_time']-a['begin_time']<=17.8 and
            re.fullmatch('[一-鿿a-zA-Z0-9 ]+',s) and 8<=len(letters(s))<=90):
            pools[int(len(letters(s))>=20)+int(len(letters(s))>=36)].append(h(s))
    rng=random.Random(order)
    veto=set()
    for z,n in zip(pools,quota,strict=True):
        rng.shuffle(z)
        veto.update(z[:n])
    return veto

if __name__=='__main__':
    w=Path(sys.argv[1])
    veto={h(t['expected']) for k in '16 09 08 19 14 M 23 07 06 13 02'.split() for t in load(w/('audio'+k)/'manifest.json')}
    veto.update(previous(w,'meeting',SEED+87,[145,300,970]))
    veto.update(previous(w,'dev',SEED+1,[140,240,360]))
    wenet(w,'audioN',['meeting'],veto,[50,200,350],2026122001)
    wenet(w,'audioD',['dev'],veto,[60,140,200],2026122002)
