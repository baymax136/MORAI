"""Same references for the human transcript and real ASR. Annotation offsets CC BY-SA 4.0."""
from pathlib import Path
import hashlib,json,re,sys
import pyarrow.parquet as pq
from harvest import pcm
from talk import LABELS as PAST
from natural8 import KEEP,REPAIR
from judge import letters

# H uses speakers withheld in every training block. T and V are official test and validation clips.
HELD={9,16}
LABELS={
    '半句中断':'H0-984:2,5 H0-1408:8,10 H0-2526:0,2 H1-819:0,4 H1-1691:3,6 H1-3128:18,20 V407:0,2 V978:0,2 T282:6,9 T324:0,3 T1280:4,8 V506:0,1:8,10 H1-1:12,15 H1-1674:0,3 H1-1675:6,9 H0-594:5,8',
    '换词重说':'H0-561:0,3 H0-595:6,8 H0-603:0,3:15,17 H0-2435:0,2:10,13 H0-2436:0,4 H1-566:0,8 T410:4,8 T925:8,12 T1273:3,6:11,12 V113:8,12 V277:0,3 V351:16,22 V390:10,14 V471:3,5 V805:19,22 V1066:1,3',
    '重复卡顿':'H0-606:5,6 H0-669:5,7 H0-1361:7,8 H0-1478:0,5 H0-1488:19,20 H0-1492:2,4 H0-1524:1,2:12,13 H0-2431:4,6 H1-547:8,9 H1-550:0,1 H1-736:0,3:6,7 H1-825:0,1 H1-858:0,1 H1-3018:1,10 H1-3040:1,3:5,6 H1-3093:0,1',
    '保留对照':'H0-994 H0-1433 H1-806 H1-857 H1-1670 H1-2970 H1-2986 T61 T495 T941 T1253 V42 V474 V513 V619 V1073',
}
def prepare(work):
    previous={z.split(':')[0] for z in (KEEP+' '+REPAIR+' '+' '.join(PAST.values())).split()}
    tables={}
    folder=work/'fieldtalk'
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
