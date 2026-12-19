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
from session11 import LABELS as LAST
from session12 import LABELS as V12
LABELS={
    "中断重说": "H1-2943:3,5:17,18 H0-700:0,3:5,6 H1-1700:0,1:5,6 H1-2398:3,4:12,14 H1-46:0,1:7,8 H2-2947:2,3:10,15:27,28 H1-800:15,18 H0-1367:1,2 H1-3055:3,4 H2-1239:6,10 H1-827:0,1 H0-2604:9,11 H0-1030:13,14 V214:0,3 H1-1640:0,6 H1-109:8,11",
    "停顿填充": "H1-536:0,1 H2-2960:0,1:11,12 H2-1199:0,1 H2-3114:0,1 T123:0,1 T69:0,1 H1-542:0,1 H1-551:0,1 T422:0,1 T1113:0,1 H1-544:0,1 V674:0,1 V830:0,1 V143:0,1 V109:0,1 V130:0,1",
    "自然短句": "T957 H0-1043 T306 H1-712 T1293 H1-818 H1-849 T805 H1-803 H1-788 V602 V1045 V639 V638 V131 V32",
    "自然长句": "H1-3006 H2-2191 H1-807 H2-1523 H1-795 T934 H1-784 H1-808 T152 T755 H1-647 V651 V561 V593 V576 V149"
}


def prepare(work):
    previous={z.split(':')[0] for z in (KEEP+' '+REPAIR+' '+' '.join(PAST.values())+' '+' '.join(PRIOR.values())+' '+' '.join(LAST.values())+' '+' '.join(V12.values())).split()}
    tables={}
    folder=work/'session13'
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
