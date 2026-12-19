"""Same references for the human transcript and real ASR. Annotation offsets CC BY-SA 4.0."""
from pathlib import Path
import hashlib,json,re,sys
import pyarrow.parquet as pq
from harvest import pcm
from talk import LABELS as PAST
from natural8 import KEEP,REPAIR
from judge import letters

# H uses speakers withheld in every training block. T and V are official test and validation clips.
from fieldtalk import LABELS as PRIOR,HELD
LABELS={
    '半句中断':'T1070:0,5 H0-754:8,11 H0-1537:0,6:8,9 H0-1571:0,3 H0-2547:2,6 H0-3236:12,15 H1-126:20,23 H1-196:6,8 H1-704:0,1 H1-796:0,2 H1-834:16,18:26,27 H1-2485:2,4 H2-1379:0,4 H2-2000:8,13 H2-2015:4,9 H2-2937:7,10',
    '换词重说':'V473:0,1:7,10 H0-596:2,5 H0-1475:5,11:14,15 H1-101:0,3 H1-745:22,26 H1-1583:2,4 H1-1686:0,4 H1-3077:2,4 H2-1509:0,2 H2-2087:7,10 H2-2182:0,5 H2-3046:21,24 H2-3064:0,2 H2-3073:0,4 H2-3137:2,8 H2-1494:0,3:11,12',
    '重复卡顿':'H0-958:0,2 H0-2460:0,2 H0-2472:8,9 H0-3152:6,7 H1-529:0,3 H1-540:0,2:9,10 H1-586:1,2 H1-605:0,1 H1-1591:2,4 H1-1699:5,6 H1-2981:0,2 H1-3001:3,4 H1-3118:3,4 H2-2050:8,10 H2-2055:4,5 H2-2110:0,2',
    '保留对照':'V239 V615 V876 V914 T206 T560 H0-718 H0-775 H0-2605 H1-549 H1-851 H1-1592 H1-1717 H2-1200 H2-2133 H2-3088'
}


def prepare(work):
    previous={z.split(':')[0] for z in (KEEP+' '+REPAIR+' '+' '.join(PAST.values())+' '+' '.join(PRIOR.values())).split()}
    tables={}
    folder=work/'session11'
    folder.mkdir(exist_ok=True)
    seen=set()
    clips=[]
    for group,items in LABELS.items():
        assert len(items.split())==16
        for item in items.split():
            k,*spans=item.split(':')
            name,index=k.split('-') if k.startswith('H') else (k[0],k[1:])
            assert k not in previous|seen
            seen.add(k)
            file={'T':'ascend','V':'val'}.get(name,'conversation-'+name[1:])
            if file not in tables:
                tables[file]=pq.read_table(work/(file+'.parquet'))
            row=tables[file].slice(int(index),1).to_pylist()[0]
            assert row['language']=='zh' and (not k.startswith('H') or row['original_speaker_id'] in HELD)
            s=re.sub(r'\s+','',row['transcription'])
            out=s
            limit=len(s)
            for span in reversed(spans):
                l,r=map(int,span.split(','))
                assert 0<=l<r<=limit
                out=out[:l]+out[r:]
                limit=l
            assert out and (s!=out)==bool(spans)
            clips.append(dict(code=k,speaker=row['original_speaker_id'],original=s,expected=out,group=group,
                              sha256=pcm(row,folder/(k+'.pcm'))))
    (folder/'manifest.json').write_text(json.dumps(clips,ensure_ascii=False),'utf8')
    print(len(clips),sorted({r['speaker'] for r in clips}))

if __name__=='__main__':
    prepare(Path(sys.argv[1]))
