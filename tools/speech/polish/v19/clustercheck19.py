"""Recording-group sensitivity check for the second WenetSpeech reserve.

Pair decisions on the identical first decode. In each panel resample
source identifiers (not individual clips), independently by panel, then
recompute pooled CER, gap-rate and originally-correct damage differences.
Some WenetSpeech identifiers denote single utterances. These clusters are
not speaker identities and cannot be used to infer speaker independence.
"""
import argparse,re
from collections import Counter
from pathlib import Path
import numpy as np

from field19 import data,load,save,fingerprint,digest
from additional19 import PANELS
from score19 import paired_data,matrix

SEED=190365
REPEATS=4000
ARMS=('auto','Qwen','1.8','4B')


def group(code):
    return re.sub(r'_S\d+$','',code)


def group_data(rows,records):
    blocks={}
    for z,t in zip(rows,records,strict=True):
        key=group(z['code'])
        summ=blocks.setdefault(key,Counter())
        common=t['auto']
        summ.update(n=1,ref=common['characters'],gaps=common['hanSpans'],clean=common['clean'])
        for arm in ARMS:
            for k in ('edits','hanRestored','damage'):
                summ[arm+k]+=t[arm][k]
    keys=['n','ref','gaps','clean',*[a+k for a in ARMS for k in ('edits','hanRestored','damage')]]
    mat=np.array([[v[k]for k in keys]for code,v in sorted(blocks.items())],dtype=np.int64)
    pooled=mat.sum(axis=0)
    assert pooled[0]==len(rows) and mat.shape[1]==16
    return mat,dict(n=len(rows),blockCount=len(blocks),singletons=int((mat[:,0]==1).sum()),
        largest=int(mat[:,0].max()),members=fingerprint(sorted((k,v['n'])for k,v in blocks.items())))


def draw(mat,rng):
    values=[]
    for k in range(0,REPEATS,40):
        sample=rng.integers(0,len(mat),size=(min(40,REPEATS-k),len(mat)))
        values.append(mat[sample].sum(axis=1))
    return np.vstack(values)


def measure(values,sampled):
    assert sampled.shape==(REPEATS,len(values))
    answer={}
    for i,control in enumerate(ARMS[1:],1):
        q={}
        for j,(metric,d) in enumerate((('cer',1),('multiRecall',2),('damage',3))):
            pt=4+j
            use=sampled[:,d]>0
            diff=100*(sampled[use,pt]-sampled[use,pt+3*i])/sampled[use,d]
            q[metric]=dict(delta=round(100*float(values[pt]-values[pt+3*i])/int(values[d]),5)
                                        if values[d]else None,
                 interval=[round(float(v),5)for v in np.quantile(diff,[.025,.975])] if len(diff)else None,
                 usable=int(use.sum()))
        answer[control]=q
    # Sensitivity to removal of any one source. Report integer
    # differences as well as percentages for rare changes.
    return dict(n=int(values[0]),reference=int(values[1]),gaps=int(values[2]),clean=int(values[3]),
                netCharacters=int(values[7]-values[4]),restored=int(values[5]),damaged=int(values[6]),
                differences=answer)


def without_one(mat):
    vals=mat[:,7]-mat[:,4]
    return dict(changedSourceBalance=int(np.count_nonzero(vals)),
                gains=int((vals>0).sum()),losses=int((vals<0).sum()),
                remainingNet=[int(vals.sum()-vals.max()),int(vals.sum()-vals.min())])


def run(a):
    audit=load(a.audit)
    assert audit['final']==digest(a.lock)
    assert audit['additionalEvaluators']['clustercheck19']==digest(Path(__file__))
    score=load(a.secondary)
    assert score['lock']==digest(a.audit) and score['evaluation']==audit['additionalEvaluators']['secondary19']
    rng=np.random.default_rng(SEED)
    sections={}
    arrays=[]
    ratios=[]
    for k in PANELS:
        rows,meta=paired_data(a.work,a.version,k)
        assert meta==score['records'][k]
        mat,labels=group_data(data(a.work,k),matrix(rows)[0])
        draws=draw(mat,rng)
        sections[k]=dict(info=labels,metrics=measure(mat.sum(0),draws),excludeOne=without_one(mat))
        arrays.append(mat)
        ratios.append(draws)
    summed=np.vstack(arrays)
    union=measure(summed.sum(0),np.sum(ratios,0))
    metrics=score['panels']['independent']['metrics']['auto']
    assert union['n']==metrics['n'] and union['netCharacters']==metrics['net']
    assert union['restored']==metrics['hanRestored'] and union['damaged']==metrics['damage']
    result=dict(sections=sections,independent=union,sourceCount=len(summed),excludeOne=without_one(summed),
        seed=SEED,repeats=REPEATS,method=digest(Path(__file__)),basedOn=digest(a.secondary),
        strata=list(PANELS),paired=True,identifier='source without trailing _S plus digits',
        difference='auto minus comparator in percentage points',commonSpeakersPossible=True)
    if a.output.exists():
        assert load(a.output)==result
    else:
        save(a.output,result)
    print(len(summed),result['excludeOne'],union['differences']['Qwen'],flush=True)


if __name__=='__main__':
    assert __debug__
    parser=argparse.ArgumentParser()
    for name in ('work','lock','audit','secondary','output'):
        parser.add_argument(name,type=Path)
    parser.add_argument('--version',default='release')
    run(parser.parse_args())
