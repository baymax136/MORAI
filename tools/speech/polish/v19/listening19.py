"""Supplementary audio review of development gaps. No human labels or changed references.

The listening notes are manual decisions by the multimodal assistant, made
with the transcript and candidate span visible, on short local excerpts with
approximate timing. They must not replace the paired main benchmark. No
listening annotations are loaded by training, recognition, or the UI.
"""
from pathlib import Path
from collections import Counter
import re,sys
from field19 import data,load,save,fingerprint,digest,letters
from score19 import paired_data
from score17 import align,omissions,exact_span

LEGEND={
 'Y':'The disputed phrase sounds present, including possible resegmentation or lexical substitution.',
 'N':'No clear support for this phrase, or a different sentence in the excerpt.',
 'T':'Possible truncation at the recording edge.',
 'I':'Weak, partial, or incomplete inside the clip.',
 'F':'Written number or unit already represented differently.',
 'S':'Word-boundary, rhotic pronunciation, or transcription convention.',
 '?':'Unresolved.',
 'O':'Possible other or overlapping voice.',
 'H':'Possible non-lexical sound.',
 'R':'Repetition, count uncertain.'
}


def review(work,version):
    path=Path(__file__).with_suffix('.json')
    notes=load(path)
    metrics={}
    proofs={}
    for name,segments in notes.items():
        assert name not in ('inter19','head19','array19') and 'check' not in name
        rows,proof=paired_data(work,version,name)
        counts=Counter()
        observed=[]
        systems={}
        guessed={}
        for row in rows:
            ref,x=map(letters,(row['expected'],row['input']))
            mapping=align(ref,x)[1]
            for a,b in omissions(mapping):
                if not re.fullmatch('[一-鿿]+',ref[a:b]):
                    continue
                n,i,j,decision=segments[len(observed)]
                assert (row['id'],a,b)==(n,i,j) and decision in LEGEND
                observed.append([n,a,b,decision])
                counts[decision]+=1
                for k in ('Qwen','1.8','4B','auto'):
                    out=letters(row['output'][k])
                    if exact_span(align(ref,out)[1],a,b):
                        systems.setdefault(k,Counter())[decision]+=1
                    if k=='auto':
                        audit=row['audit']
                        guessed.setdefault(decision,Counter()).update(
                            clipTrigger=int(bool(audit.get('possibleMulti'))),
                            clipMark=int(bool(audit.get('manual') and audit.get('reviewMs'))))
        assert observed==segments
        metrics[name]=dict(n=len(observed),counts=dict(counts),matches=systems,
                           clipOnly=guessed)
        proofs[name]=dict(**proof,notes=fingerprint(observed))
    return dict(assistantListeningOnly=True,blind=False,humanVerified=False,development=True,
               includesBothMicrophones=True,omittedPanel='overlap19',labelsModified=False,
               legend=LEGEND,notes=digest(path),metrics=metrics,proof=proofs)


if __name__=='__main__':
    assert __debug__
    result=review(Path(sys.argv[1]),sys.argv[2])
    print(sum(v['n'] for v in result['metrics'].values()),result['metrics']['archive'])
    save(Path(sys.argv[3]),result)
