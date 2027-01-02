"""Choose another local evaluation panel without consuming models or hypotheses.

Each row is a single untouched headset recording. Keep concurrent voices and
hesitations in separate strata. Original speakers or sessions may recur, but
no source sample, protected time interval or normalized reference is reused.
"""
from pathlib import Path
from collections import Counter
from bisect import bisect_left
import re,sys
from field19 import data,h,fingerprint,letters,digest,load
from pauseclip19 import claim,finish,check
from headset19 import labels,FORBID
from sessions19 import exclude,repeated
from concurrent19 import GUARD
from freshintent19 import RULES

PANEL = 'followvoice19'
QUOTA = dict(overlap=600,echo=600,restart=600,quiet=600)
LIGHT = re.compile(r'嗯|哦|啊|啊对|呃|这个|那个|好像|然后|应该|就是|是吧|比如|一下')


def covered(work, parent):
    seen, files, times = exclude(work, parent)
    for row in data(work, 'sessions19'):
        seen.add(h(row['expected']))
        files.add(row['sha256'])
        times[row['session']].append((row['start'] - GUARD, row['stop'] + GUARD))
    return seen, files, times


def overlap_seconds(a, b, others):
    # Count the union of other speakers' activity, including triple talk once.
    cursor, samples = a, 0
    for lo,hi in others:
        if hi>cursor:
            samples += max(0, min(hi,b) - max(lo,cursor))
            cursor = max(hi,cursor)
    return samples / 16000.


def pool(work, memory):
    seen, _, used = memory
    for part in ('ali-Headset', 'ali-Eval', 'ali-Test'):
        folder = work / part
        for session, lanes in sorted(labels(folder).items()):
            if len(lanes)<2:
                continue
            blocked = sorted(used[session])
            for speaker,(path,size,line) in sorted(lanes.items()):
                others = sorted((l,r) for who,(_,_,rows) in lanes.items() if who!=speaker
                                for l,r,_,_ in rows)
                starts = [z[0] for z in others]
                for i,(a,_,_,_) in enumerate(line):
                    if a<0:
                        continue
                    lo = a-min(2400,max(0,(a-(line[i-1][1] if i else 0))//2))
                    pieces, sentence = [],''
                    for j,(u,b,_,phrase) in enumerate(line[i:i+7],i):
                        if (b>size or b-lo>16*16000 or FORBID.search(phrase)
                                or j>i and not 0<=u-line[j-1][1]<=23680):
                            break
                        hi=b+min(2400,max(0,((line[j+1][0] if j+1<len(line) else size)-b)//2))
                        if any(lo<d and hi>c for c,d in blocked):
                            break
                        sentence+=phrase
                        pieces.append(dict(text=phrase,lo=(u-lo)//16,hi=(b-lo)//16))
                        clean = letters(sentence)
                        if len(clean)>96:
                            break
                        if len(clean)<14 or hi-lo<4*16000 or h(sentence) in seen:
                            continue
                        seconds=(hi-lo)/16000.
                        fraction=overlap_seconds(lo,hi,others[:bisect_left(starts,hi)])/seconds
                        if fraction>.68:
                            continue
                        repeat=repeated(clean)
                        if fraction>=.18:
                            category='overlap'
                        elif repeat>1 and j>i:
                            category='echo'
                        elif (any(c.search(clean) for c in RULES.values()) or
                              len(LIGHT.findall(clean))>=3 or
                              any(b['lo']-a['hi']>590 for a,b in zip(pieces,pieces[1:]))):
                            category='restart'
                        elif fraction<=.025:
                            category='quiet'
                        else:
                            continue
                        yield dict(session=session,speaker=speaker,part=part,file=path,
                            source='AliMeeting headset',code=f'{session}_{speaker}@{lo}-{hi}',
                            start=lo,stop=hi,seconds=seconds,expected=sentence,repeated=repeat,
                            turns=list(pieces),category=category,overlap=round(fraction,6))


def select(work,parent):
    memory=covered(work,parent)
    candidates=list(pool(work,memory))
    print('available',len(candidates),Counter(r['category'] for r in candidates),flush=True)
    target=work/PANEL
    target.mkdir(exist_ok=True)
    counts,meeting,person=Counter(),Counter(),Counter()
    def key(r):
        c=r['category']
        return (('echo','restart','overlap','quiet').index(c),
                -r['repeated'] if c=='echo' else 0,
                (r['seconds']<7) if c!='quiet' else False,
                h('follow-voice-19-1250/'+r['code']))
    rows=[]
    for r in sorted(candidates,key=key):
        label=r['category']
        if counts[label]>=QUOTA[label] or person[r['speaker']]>=18 or meeting[r['session']]>=36:
            continue
        if (ok:=claim(work,r,memory,target)):
            counts[label]+=1
            person[r['speaker']]+=1
            meeting[r['session']]+=1
            rows.append(ok)
    finish(target,rows,distribution=dict(counts),method=digest(Path(__file__)),
           candidates=fingerprint(candidates),prior=digest(work/'shipLock19.json'))
    assert len(rows)==sum(counts.values())
    check(work,PANEL)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Assertions required')
    select(*map(Path,sys.argv[1:3]))

