"""Evaluate the local SayIt 4B text model on the very same final ASR drafts."""
from pathlib import Path
import json,sys,statistics,math
HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
from compare import baseline, Decoder, SAYIT, build_id, digest


def test(work,root,log,destination):
    a=[json.loads(line) for line in (work/log).read_text('utf-8-sig').splitlines()]
    samples=[row for row in a if row['event']=='done']
    assert samples and len(set(r['case'] for r in samples))==len(samples)
    out={}
    with Decoder(root,SAYIT,verify=True) as model:
        assert baseline(model,'有一个新的语音输入测试。')['mode']=='sayit'
        for sample in samples:
            item=baseline(model,sample['draft'])
            item['source']=digest(sample['draft'])
            out[sample['case']]=item
            print(sample['case'],item['mode'],item['editMs'],flush=True)
    (work/destination).write_text(json.dumps(dict(tag=build_id('sayit'),cases=out),
                                            ensure_ascii=False,indent=2),'utf8')


if __name__=='__main__':
    test(Path(sys.argv[1]),Path(sys.argv[2]),sys.argv[3],sys.argv[4])
