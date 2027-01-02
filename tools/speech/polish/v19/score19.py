"""Per-clip paired scoring. Only aggregates and anonymous integrity hashes are published."""
from collections import Counter
from pathlib import Path
import argparse,re
import numpy as np
from field19 import load,save,data,letters,fingerprint,digest
from record19 import load_run
from score17 import align,omissions,exact_span,neutral
from bench19 import NEW

RESERVE='roomcheck19 webcheck19 readcheck19 mixcheck19'.split()
BASE='Qwen'
LABELS=(BASE,'1.8','4B','text','auto','preview')
HAN=re.compile('[一-鿿]+')
FILLER=re.compile('[嗯呃]')


def paired_data(work,version,name,dev=False):
    doc=load(work/'experiments'/version/(name+'.json'))
    packet=load_run(work,name,'whole')
    heard=[z['heard'] for z in packet['rows']]
    strings=[x[0] for x in heard]
    def check(d):
        assert d['key']['audio']==packet['source']
        assert d['key']['inputs']==fingerprint(strings)
        assert d['key']['observations']==fingerprint(heard)
    check(doc)
    assert doc['outputs']==fingerprint(doc['results']) and len(doc['results'])==len(strings)
    source={BASE:strings}
    proofs={BASE:fingerprint(strings)}
    for label in ('1.8','4B'):
        path=work/'baseline'/(name+'-'+label+'.json')
        if dev and not path.exists():
            continue
        obj=load(path)
        check(obj)
        assert obj['key']['version']==label
        source[label]=[r['text'] for r in obj['results']]
        proofs[label]=fingerprint(source[label])
        assert proofs[label]==obj['outputs'] and len(source[label])==len(strings)
    for label in ('text','auto','preview'):
        source[label]=[r[label] for r in doc['results']]
        proofs[label]=fingerprint(source[label])
    pairs=[]
    for j,(row,record,net) in enumerate(zip(data(work,name),doc['results'],packet['rows'],strict=True)):
        pairs.append(dict(panel=name,id=j,input=strings[j],expected=row['expected'],ms={},
                          output={k:v[j] for k,v in source.items()},audit=record['audit'],plain=record['plain'],
                          retry=int('0' in net.get('recovery',{}))))
    return pairs,dict(**doc['key'],predictions=proofs,outputs=doc['outputs'],
                      labels=fingerprint([r['expected'] for r in pairs]),n=len(pairs))


def no_fillers(text):
    return FILLER.sub('',letters(text))


def errors(ref,out):
    d,idx,extra=align(ref,out)
    return d,idx,extra


def boundary_quality(ref,x,index,alignment):
    """Score a displayed character position, without conflating it with a clip hit.

    Use the same reference-first tie breaking as the CER computation. For a
    repeated character several equivalent alignments may differ by one.
    """
    _,matched,extra=alignment
    at=0
    faults=[]
    skipped=[]
    for j,k in enumerate(matched):
        for _ in range(extra[j]):
            faults.append(at)
            at+=1
        if k<0:
            faults.append(at)
        if k==-1:
            skipped.append(at)
        else:
            at+=1
    faults.extend(range(at,at+extra[-1]))
    assert at+extra[-1]==len(x) and 0<=index<=len(x)
    multi={sum(v!=-1 for v in matched[:a])+sum(extra[:a+1]) for a,b in omissions(matched)
           if HAN.fullmatch(ref[a:b])}
    return dict(junctionScored=1,junctionClean=int(not faults),
                junctionExactFault=int(index in faults),
                junctionNearbyFault=int(any(abs(k-index)<=1 for k in faults)),
                junctionAtDeletion=int(index in skipped),
                junctionAtMulti=int(index in multi),
                junctionNearMulti=int(any(abs(k-index)<=1 for k in multi)))


def matrix(rows):
    stats=Counter()
    vectors=[]
    for row in rows:
        ref,x=map(letters,(row['expected'],row['input']))
        alt=no_fillers(ref)
        norm=neutral(row['expected'])
        before,prev,first=errors(ref,x)
        spans=list(omissions(prev))
        han=[(a,b) for a,b in spans if HAN.fullmatch(ref[a:b])]
        long=[(a,b) for a,b in spans if b-a>=4]
        hints=row['audit']
        if (hints.get('junctionReview') and 'junctionIndex' in hints and
                chr(10) not in row['input'] and HAN.fullmatch(x)):
            stats.update(boundary_quality(ref,x,hints['junctionIndex'],(before,prev,first)))
        positive=bool(hints.get('possibleMulti'))
        stats.update(n=1,retry=row.get('retry',0),hasGap=int(bool(spans)),hasHanGap=int(bool(han)),
                     marked=int(positive),markedGap=int(positive and bool(spans)),markedHanGap=int(positive and bool(han)))
        # The internal trigger, visible time marker and verified change are
        # distinct decisions. A clip is not a localization or recovery success.
        visible=bool(hints.get('reviewMs') or hints.get('timeMarked'))
        flagged=bool(hints.get('manual') and visible)
        amended=bool(hints.get('accepted'))
        automatic=bool(amended and hints.get('added',0)>=2)
        for key,value in [('visible',visible),('manualShown',flagged),('acceptedRow',amended),
                          ('autoMulti',automatic),('trigger',positive)]:
            stats[key]+=int(value)
            stats[key+'HanGap']+=int(value and bool(han))
            stats[key+'Clean']+=int(value and not before)
        stats['manualHanGap']+=int(bool(hints.get('manual')) and bool(han))
        stats['acceptedHanGap']+=int(amended and bool(han))
        for key in ('review','manual','accepted','spokenLanguage','keepInterjection','keepFact','keepAudio',
                    'keepSpeech','acousticText','isolatedSpeech','windows','languageViews','restart','extraIsland','speechIsland','softSlots','attribution','keepHomophone','incompleteCheck',
                    'spellingReview','spellingVerified','shifted','fading','phaseClaim','phasePatch','phaseReview',
                    'fragments','fragment','collapsed','localContrast','focusedPhones','spatialVotes','alternateTails','verifiedWord',
                    'dualSpelling','boundaryConfirmed','important','acousticVotes','combined','leadingReview','tempoRegions','tempoViews','tailProof','tempoPatch','tempoReview','qualifierViews','qualifier','ordinal','polar',
                    'localSeam','localVotes','compressedVotes','presence','persistentPhones','rush','rushViews','overlap','hiddenSpeech',
                    'boundaryRead','languageBoundary','turnScoreShown','gapScoreShown','gapReview','gapRestored','junctionReview','junctionRestored','junctionReplaced','pauseInsert','compressedWord','repeatedSpelling','rankReview','rankConfirmed'):
            stats[key]+=int(hints.get(key,0))
        base=dict(n=1,characters=len(ref),clean=int(not before),spans=len(spans),gapsInRows=int(bool(spans)),
                  longSpans=len(long),hanSpans=len(han),neutralChars=len(norm),noFillerChars=len(alt))
        result={}
        for label,s in row['output'].items():
            y=letters(s)
            cost,at,extra=errors(ref,y)
            added=sum(max(0,b-a) for a,b in zip(first,extra,strict=True))
            delta=cost-before
            got=lambda ranges:sum(exact_span(at,a,b) for a,b in ranges)
            result[label]=dict(**base,edits=cost,exact=int(not cost),damage=int(not before and bool(cost)),
                changed=int(x!=y),better=int(delta<0),worse=int(delta>0),net=-delta,
                restored=got(spans),longRestored=got(long),hanRestored=got(han),deleted=at.count(-1),
                substitutions=at.count(-2),insertions=sum(extra),falseInsertions=added,
                falseInsertionRows=int(bool(added)),restoredInExactRows=0 if cost else len(spans),
                neutralEdits=align(norm,neutral(s))[0],noFillerEdits=align(alt,no_fillers(y))[0])
        vectors.append(result)
    return vectors,stats


def aggregate(vectors):
    result={}
    for label in vectors[0]:
        total=Counter()
        for record in vectors:
            total.update(record[label])
        assert total['edits']==total['deleted']+total['substitutions']+total['insertions']
        result[label]=dict(total,cer=round(total['edits']*100/total['characters'],3),
            neutralCer=round(total['neutralEdits']*100/total['neutralChars'],3),
            noFillerCer=round(total['noFillerEdits']*100/total['noFillerChars'],3))
    return result


def bootstrap(vectors,label,control,seed=1918,n=3000):
    # Delta in CER points. Unit is an utterance. Entire pair resampled together.
    rng=np.random.default_rng(seed)
    a=np.asarray([[d[label]['characters'],d[label]['edits']-d[control]['edits'],
                   d[label]['exact']-d[control]['exact']] for d in vectors],dtype=np.int32)
    acc=[]
    for offset in range(0,n,50):
        ids=rng.integers(0,len(a),size=(min(n-offset,50),len(a)))
        acc.append(a[ids].sum(1))
    m=np.vstack(acc)
    q=lambda x:[round(float(v),4) for v in np.quantile(x,[.025,.975])]
    return dict(n=n,seed=seed,cerPoints=round(float(100*a[:,1].sum()/a[:,0].sum()),4),
                cer95=q(100*m[:,1]/m[:,0]),exactPoints=round(float(100*a[:,2].mean()),4),
                exact95=q(100*m[:,2]/len(a)),wins=int((a[:,1]<0).sum()),losses=int((a[:,1]>0).sum()))


def tabulate(name,vec,alarms,confidence=False):
    scores=aggregate(vec)
    print(name,' '.join(str(k)+'='+str(alarms[k]) for k in ('n','hasHanGap','marked','markedHanGap','manual','accepted','spokenLanguage','keepInterjection')))
    for k,z in scores.items():
        print(k,*[z[v] for v in 'cer noFillerCer exact clean damage better worse falseInsertions restored spans hanRestored hanSpans'.split()])
    ci={k:bootstrap(vec,'auto',k) for k in (BASE,'1.8','4B') if k in scores} if confidence else {}
    # Clip-level burden and recall against paired transcript alignments.
    def ratio(x,n):
        return round(x/n,6) if n else None
    detection={}
    for key in ['trigger','visible','manualShown','acceptedRow','autoMulti']:
        hits,marked=alarms[key+'HanGap'],alarms[key]
        total,pos=alarms['n'],alarms['hasHanGap']
        negative=total-pos
        assert 0<=hits<=marked<=total and hits<=pos and 0<=marked-hits<=negative
        detection[key]=dict(positive=pos,negative=negative,hit=hits,falsePositive=marked-hits,marked=marked,
                          precision=ratio(hits,marked),recall=ratio(hits,pos),specificity=ratio(negative-marked+hits,negative),
                          cleanFlagged=alarms[key+'Clean'],rate=ratio(marked,total))
    return dict(metrics=scores,audit=dict(alarms),paired=ci,detection=detection)


def main(args):
    matrixes={}
    panels={}
    records={}
    for name in args.panels:
        rows,records[name]=paired_data(args.work,args.name,name,args.dev)
        vec,alarms=matrix(rows)
        matrixes[name]=(vec,alarms)
        panels[name]=tabulate(name,vec,alarms,not args.dev and name=='archive')
    if not args.dev:
        tests=NEW+['pause19']
        main_sets=['archive',*tests]
        assert list(args.panels) in (main_sets,main_sets+RESERVE)
        assert all(len({z[k] for z in records.values()})==1 for k in ('model','files','script'))
        groups=[('close',NEW[:4]),('far',NEW[4:6]),('first',NEW),('new',tests),('all',main_sets)]
        if list(args.panels)!=main_sets:
            groups.extend([('confirmation',RESERVE),('fresh',tests+RESERVE),('overall',args.panels),
                           ('withoutMainRoom',[p for p in tests+RESERVE if p not in NEW[4:6]]),
                           ('withoutMeetings',[p for p in tests+RESERVE if p not in [*NEW[4:6],'roomcheck19']])])
        for name,subset in groups:
            vec=sum([matrixes[key][0] for key in subset],[])
            alarms=Counter()
            for key in subset:
                alarms.update(matrixes[key][1])
            panels[name]=tabulate(name,vec,alarms,True)
    if args.output:
        save(args.output,dict(records=records,panels=panels,scoring=digest(Path(__file__))))


if __name__=='__main__':
    assert __debug__
    cli=argparse.ArgumentParser()
    cli.add_argument('work',type=Path)
    cli.add_argument('name')
    cli.add_argument('panels',nargs='+')
    cli.add_argument('--dev',action='store_true')
    cli.add_argument('--output',type=Path)
    main(cli.parse_args())
