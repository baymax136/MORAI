"""Long uninterrupted headset speech, disjoint from every shorter recording.

Use an original span of one meeting microphone. Select sustained speech
with unusually little silence at a standard ASR cut. No transcripts of
the recognizer or of an editor are consulted. Keep both time partitions.
"""
from pathlib import Path
from collections import Counter
import hashlib, re, sys
import numpy as np
from audio18 import ranges
from concurrent19 import GUARD
from field19 import h, digest, letters
from pauseclip19 import state, finish, check
from headset19 import labels, FORBID

NAMES = ('flowdev', 'flow19')
RATE = 16000
PRIOR = ('hesitatedev','hesitate19','intent19','nearbydev','nearby19')


def sections(signal):
    """Rank cuts by 200 ms activity relative to the recording's typical frame."""
    clip = signal.tobytes()
    n = len(signal)//320
    power = signal[:320*n].astype('f').reshape(-1,320).std(axis=1)
    median = float(np.median(power))
    if median < 30:
        return []
    cuts = []
    for a,b in list(ranges(clip))[:-1]:
        k = b//640
        v = float(np.mean(power[k-5:k+5]))
        cuts.append(dict(at=b//32, relative=round(v/median,6)))
    return cuts


def pool(work,active):
    folder = work/'ali-Headset'
    for meeting, people in sorted(labels(folder).items()):
        development = int(h('pair'+meeting)[:4],16)%4 == 0
        for person,(file,size,seq) in sorted(people.items()):
            rival = sorted(z for p,v in people.items() if p != person for z in v[-1])
            wave = np.memmap(folder/file,'<i2','r')
            at = 0
            for i,(start,_,_,_) in enumerate(seq):
                if start < 0:
                    continue
                while at < len(rival) and rival[at][1] <= start:
                    at += 1
                end = i
                for j,(a,b,_,s) in enumerate(seq[i:i+22],i):
                    if (b <= a or b > size or FORBID.search(s) or
                            b-start > 54*RATE or j>i and not 0<=a-seq[j-1][1]<=RATE*1.5
                            or any(r>start and l<b for l,r in active[meeting])):
                        break
                    if b-start < 24*RATE:
                        continue
                    other = 0
                    for q in range(at,len(rival)):
                        a0,b0 = rival[q][:2]
                        if a0 >= b:
                            break
                        other += max(0,min(b0,b)-max(start,a0))
                    if other <= .095*(b-start):
                        end = j
                if end <= i:
                    continue
                entries = seq[i:end+1]
                stop = entries[-1][1]
                target = ''.join(t for _,_,_,t in entries)
                if not 66 <= len(letters(target)) <= 325:
                    continue
                before = seq[i-1][1] if i else 0
                after = seq[end+1][0] if end+1 < len(seq) else size
                a = start-min(1600,max(0,(start-before)//2))
                b = stop+min(1600,max(0,(after-stop)//2))
                cuts = sections(wave[a:b])
                if not cuts:
                    continue
                turns = [dict(lo=(l-a)//16,hi=(r-a)//16,text=t) for l,r,_,t in entries]
                yield dict(session=meeting,speaker=person,code=f'{meeting}_{person}@{a}-{b}',
                           source='AliMeeting headset',part=folder.name,file=file,start=a,stop=b,
                           expected=target,seconds=(b-a)/RATE,development=development,cuts=cuts,turns=turns)
            del wave


def prepare(work):
    known, hashes, active = state(work,PRIOR)
    candidates = list(pool(work,active))
    print('available', Counter(z['development'] for z in candidates),flush=True)
    def order(r):
        return (-max(z['relative'] for z in r['cuts']),h('flow'+r['code']))
    meetings = set()
    for i,(name,limit) in enumerate(zip(NAMES,(160,360))):
        dest = work/name
        dest.mkdir(exist_ok=True)
        people = Counter()
        rows = []
        for z in sorted(candidates,key=order):
            if z['development'] != (i==0) or people[z['speaker']] >= 10:
                continue
            a,b,key = z['start'],z['stop'],z['session']
            label = h(z['expected'])
            if label in known or any(a<y and x<b for x,y in active[key]):
                continue
            assert re.fullmatch(r'[a-zA-Z0-9_@-]+',z['code'])
            with (work/z['part']/z['file']).open('rb') as f:
                f.seek(2*a)
                pcm = f.read(2*(b-a))
            assert len(pcm) == 2*(b-a) and 24*32000 <= len(pcm) <= 55*32000
            sha = hashlib.sha256(pcm).hexdigest()
            if sha in hashes:
                continue
            path = dest/(z['code']+'.pcm')
            if path.is_file():
                assert digest(path) == sha
            else:
                path.write_bytes(pcm)
            known.add(label)
            hashes.add(sha)
            active[key].append((a-GUARD,b+GUARD))
            people[z['speaker']] += 1
            rows.append(dict(z,audio=name+'/'+path.name,sha256=sha))
            if len(rows) == limit:
                break
        assert rows and not meetings.intersection(r['session'] for r in rows)
        meetings.update(r['session'] for r in rows)
        finish(dest,rows,selector=digest(Path(__file__)),cuts=sum(len(z['cuts']) for z in rows),
               medianActivity=round(float(np.median([max(d['relative'] for d in z['cuts'])for z in rows])),5))
        check(work,name)


if __name__ == '__main__':
    assert __debug__
    prepare(Path(sys.argv[1]))

