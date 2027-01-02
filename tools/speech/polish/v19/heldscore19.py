"""Frozen paired evaluation of previously unused recordings.

All joins are by the sealed waveform order, transcript hash and actual
first decode. WenetSpeech and the cue-enriched AliMeeting sample are
reported separately. Subgroups, overlapping sessions and other extracts
never inflate the recording count.
"""
import argparse
from collections import Counter,defaultdict
from pathlib import Path
import numpy as np
from field19 import digest,load,fingerprint,letters
from trialgate19 import guard,once,parser,paired,source,ROOMS,PANELS
from score19 import aggregate,matrix,tabulate
from clustercheck19 import group_data,draw,measure,without_one,SEED,REPEATS,ARMS
from attributed19 import check,gaps,measure as attribute

FILE=Path(__file__)
TOTAL='combined'
GENERAL='wenet'
MARKERS=('possibleMulti','manual','accepted','mixedReview','polarityReview','coverageReview','overlap',
         'hiddenSpeech','gapReview','clockReview','gapRestored','clockRestored','junctionReview',
         'junctionRestored','syllableVerified','repeatedSpelling','rhoticPatch','incompleteCheck')


def strict(rows):
    summaries=defaultdict(Counter)
    causes=defaultdict(Counter)
    for r in rows:
        ref,x=map(letters,(r['expected'],r['input']))
        d,spans=gaps(ref,x)
        for label,output in r['output'].items():
            z=attribute(ref,x,letters(output),d,spans)
            summaries[label].update(z)
            if label!='auto':continue
            for k in MARKERS:
                if r['audit'].get(k):
                    causes[k].update(n=1,hasContiguousHan=int(bool(spans)),clean=int(d==0),
                        changed=int(x!=letters(output)),extraOccurrenceAndBetter=z['improving'])
    return dict(byOutput=dict(summaries),triggers=dict(causes))


def join_strict(group):
    z={}
    for col in ('byOutput','triggers'):
        accum=defaultdict(Counter)
        for panel in group:
            for key,entries in panel[col].items():
                accum[key].update(entries)
        z[col]=dict(accum)
    return z


def arrays(key,manifest,vec,rng):
    is_meeting=key==PANELS[-1]
    if is_meeting:
        manifest=[dict(code=r['session'])for r in manifest]
    mat,labels=group_data(manifest,vec)
    labels['unit']='AliMeeting session' if is_meeting else 'WenetSpeech source code without terminal _S number'
    return mat,draw(mat,rng),labels


def combined(cases):
    points=np.vstack([z[0]for z in cases])
    sampled=np.sum([z[1]for z in cases],axis=0)
    return dict(values=measure(points.sum(0),sampled),leaveOneOut=without_one(points),
                groups=len(points),membership=[z[2]for z in cases])


def summarize(name,subset,store):
    parts=[store[k] for k in subset]
    vec=[m for p in parts for m in p['vector']]
    warnings=Counter()
    for p in parts:warnings.update(p['audit'])
    result=tabulate(name,vec,warnings,confidence=False)
    result['actualInsertions']=join_strict([p['strict'] for p in parts])
    result['grouped']=combined([p['arrays'] for p in parts])
    result['capped4B']=sum(p['limited']for p in parts)
    result['composition']=list(subset)
    for k,z in result['metrics'].items():
        s=result['actualInsertions']['byOutput'][k]
        assert z['n']==s['rows']==len(vec)
        assert z['hanSpans']==s['spans'] and z['hanRestored']==s['matched']
    common=result['metrics']['auto']
    z=result['grouped']['values']
    assert z['n']==common['n'] and z['reference']==common['characters'] and z['netCharacters']==common['net']
    assert z['restored']==common['hanRestored'] and z['damaged']==common['damage']
    # Sensitivity if the capped stock calls were excluded instead of
    # falling back to the unedited primary ASR string.
    complete=[row for p in parts for j,row in enumerate(p['vector']) if j not in p['limitedRows']]
    if len(complete)!=len(vec):
        assert len(vec)-len(complete)==result['capped4B']
        result['withoutCapped4B']=aggregate(complete)
    result['pairedRowCounts']={}
    for control in ('Qwen','1.8','4B'):
        result['pairedRowCounts'][control]=dict(
            wins=sum(r['auto']['edits']<r[control]['edits']for r in vec),
            losses=sum(r['auto']['edits']>r[control]['edits']for r in vec),
            tied=sum(r['auto']['edits']==r[control]['edits']for r in vec))
    return result


def run(a):
    check()
    lock,proof=guard(a)
    rng=np.random.default_rng(SEED)
    groups={}
    checks={}
    for k in PANELS:
        items=source(a.work,k,lock)
        rows,info=paired(a,k,lock,proof)
        checks[k]=info
        base=load(a.work/'baseline'/(k+'-4B.json'))
        capped={j for j,s in enumerate(base['results'])if s.get('capped')}
        assert len(capped)==proof['inputs']['audio'][k]['limited']
        assert all(rows[j]['input']==rows[j]['output']['4B']for j in capped)
        vec,audit=matrix(rows)
        groups[k]=dict(vector=vec,audit=audit,strict=strict(rows),
                       arrays=arrays(k,items,vec,rng),limitedRows=capped,limited=len(capped))
        print('verified',k,len(rows),len(capped),flush=True)
    panels={k:summarize(k,[k],groups)for k in PANELS}
    panels[GENERAL]=summarize(GENERAL,ROOMS,groups)
    panels[TOTAL]=summarize(TOTAL,PANELS,groups)
    assert panels[TOTAL]['metrics']['Qwen']['n']==12561
    result=dict(lock=digest(a.lock),proof=digest(a.proof),evaluator=digest(FILE),inputs=checks,
                identity=fingerprint(checks),panels=panels,version=a.version,
                inference=dict(seed=SEED,replicates=REPEATS,paired=True,stratifiedByPanel=True,controlOrder=list(ARMS),
                 commonSpeakersPossible=True,units='sources or sessions, not necessarily independent speakers',
                 direction='auto minus control in percentage points',limits='percentiles 2.5 and 97.5'))
    once(a.output,result)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Assertions required')
    p=argparse.ArgumentParser()
    parser(p)
    a=p.parse_args()
    if not a.output:p.error('Expected --output')
    run(a)

