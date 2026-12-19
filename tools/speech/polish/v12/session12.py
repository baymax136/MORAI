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
LABELS={
    '中断重说':'H1-2971:0,2:18,19 H1-3096:2,6 H0-1541:8,10:17,18 H0-592:2,7:14,16 H0-635:11,12 H1-3058:0,2:5,10 H2-2045:6,11 H2-2217:0,1:8,10 H0-2413:0,1:7,8:11,12 H1-801:4,6 H2-2113:0,4 H2-2105:0,6 H2-2177:0,2 H1-185:2,3:5,6 H1-1679:0,3 H1-2969:13,15',
    '停顿填充':'V704:0,1 H0-928:0,1 V465:0,1 H1-561:0,1 V408:0,1 V926:0,1 H0-640:8,9 H1-537:0,1 H2-3045:0,1 V551:0,1 T1252:5,6 H1-696:0,1 H0-1470:0,1 V569:2,3 H0-1339:0,1 H0-694:0,1',
    '正常复现':'V609 H1-1587 H0-677 V133 H1-2989 V622 T1138 H1-790 H1-3059 H0-1479 T1211 T1123 H0-674 T1021 V208 T535',
    '正常陈述':'V87 T89 H1-604 H1-556 V1100 V831 V118 H2-1484 H1-553 H0-3221 T31 H0-2488 V360 H1-786 V231 H1-789'
}


def prepare(work):
    previous={z.split(':')[0] for z in (KEEP+' '+REPAIR+' '+' '.join(PAST.values())+' '+' '.join(PRIOR.values())+' '+' '.join(LAST.values())).split()}
    tables={}
    folder=work/'session12'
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
