"""Select utterances by timing and reference alone. No ASR or system output.

One unmodified channel, no overlapping audio between evaluation rows.
Exhaustive single-speaker subset plus a separate crosstalk stress test.
"""
from collections import Counter
import hashlib
import re
import sys
from pathlib import Path

import soundfile as sf

HERE = Path(__file__).resolve().parent
sys.path.extend(str(HERE.parent/k) for k in ('advance19','quality19','review19'))
sys.path.append(str(HERE))
import roomsource
from far19 import grid
from field19 import data, digest, fingerprint, h, letters, load, raw, save
from reserve import SIGNALS
from select_more import clue

PREVIOUS = '01d082bc09c1e99cc485668a274cd330bfc11b256d18e44329852645bd812310'
SPEECH = """archive
aishell18 aishell19 aishelltrain array19 arraydev arrayreserve19 brief19 brisk19
briskdev conference19 crowdreserve19 decisions19 dev19 everyday19 fardev fieldtalk19
final16 finaloral19 fleurstrain flow19 flowdev fluency19 followshort19 followturn19
followvoice19 foreigntrain freshlive19 freshroom19 freshweb19 hall19 head19 headdev
hesitate19 hesitatedev intent19 inter19 interdev latestlive19 latestnet19 latestroom19
meeting19 mixcheck19 mixed17 mixed18 nearby19 nearbydev net19 newsample19 newspeech19
overlap19 parallel19 pause19 pausedev read-test read15 read16 read17 read18 read19
readcheck19 reserve16 restart19 roomcheck19 session15 session16 session17 session18
session19 sessions19 speech19 switch19 switchback19 switchdev talk talk19 talkdev
testfresh testlegacy turnreserve19 voicedev voicetest webcheck19""".split()
REGISTRY = ('dual17','text-context','text-revision','runtime-dialogue','editsA','editsB',
            'editsDialog','editsMix','rehearsal','smoothA','smoothB','smoothC','smoothD')
QUIET, ORAL, MIXED = PANELS = ('floor19','retake19','exchange19')
MAX_ORAL, MAX_MIXED = 540, 500
RATE = 16000


def previous(w, files):
    assert digest(w/'advance-lock.json') == PREVIOUS
    seen, waves = set(), set()
    names = re.compile(r'202007(?:04|05|10|12|13|14)_M_R')
    for key in SPEECH:
        for item in data(w,key):
            if names.search(str(item)):
                raise RuntimeError(f'Existing session in {key}')
            waves.add(item['sha256'])
            seen.add(h(item['expected']))
    books = {}
    for key in REGISTRY:
        p = w/key/'registry.json'
        books[key] = digest(p)
        book = load(p)
        for part in ('train','valid','validation'):
            seen.update(book.get(part,[]))
    assert len(files)==47 and all(names.match(z) for z in files)
    return seen, waves, dict(protected=len(seen), recordings=len(waves),
                             sources=books, reference=fingerprint(sorted(seen)),
                             audio=fingerprint(sorted(waves)))


def partition(turns):
    # A cluster with any positive overlap is indivisible. Preserve short
    # pauses, interrupt only between turns. Keep each original speaking turn
    # in full even if it exceeds the preferred span for several turns.
    clusters = []
    end = -1
    for t in turns:
        if t[0]>=end:
            clusters.append([])
        clusters[-1].append(t)
        end = max(t[1],end)
    block = []
    for group in clusters:
        last = max(v[1] for v in group)
        if block and (group[0][0]-end>.75*RATE or last-block[0][0]>11.2*RATE
                      or group[0][2]!=block[-1][2] or len(group)>1
                      or len({v[2] for v in block})>1):
            yield block
            block = []
        block.extend(group)
        end = last
    if block:
        yield block


def signal(item):
    text = letters(item['expected'])
    for j,regex in enumerate(SIGNALS):
        m = regex.search(text)
        if m and (j<3 or len(set(m[0]))>=4):
            return j
    if re.search(r'([一-鿿]{2,5})\1',text):
        return len(SIGNALS)
    if clue(item):
        return len(SIGNALS)+1
    return -1


def records(root, key, meta):
    label = root/(key+'.TextGrid')
    assert digest(label)==meta['sha']
    file = root/(key+'.flac')
    info = sf.info(file)
    assert info.samplerate==RATE and info.channels==8 and info.subtype=='PCM_16'
    groups = list(partition(grid(label)))
    assert groups
    edge = 0
    for i,part in enumerate(groups):
        a,b = part[0][0],max(z[1] for z in part)
        next_start = groups[i+1][0][0] if i+1<len(groups) else info.frames
        start,stop = a-min((a-edge)//2,2400), b+min((next_start-b)//2,2400)
        assert edge<=start<=a<b
        edge = b
        if b>info.frames or stop>b+2400 or stop>info.frames:
            continue
        y = ''.join(m[-1] for m in part)
        if (not 1.8*RATE<=b-a<=17.5*RATE or re.search(r'[<>&#%$]',y)
                or not 8<=len(letters(y))<=102):
            continue
        overlap = 0
        cursor = a
        for l,r,_,_ in part:
            overlap += max(0,min(cursor,r)-l)
            cursor = max(cursor,r)
        voices = len({m[2] for m in part})
        yield dict(source='AISHELL-4',session=key,code=key+f'@{start}-{stop}',channel=0,expected=y,
                   start=start,stop=stop,intervals=len(part),speaker=key+'-'+str(part[0][2]),
                   voices=voices,overlap=overlap/RATE,seconds=(stop-start)/RATE)


def crop(w, parts, memory, metadata):
    folder = w/'a5source'
    files = {}
    for name,items in parts.items():
        for row in items:
            files.setdefault(row['session'],[]).append((row['start'],name,row))
        (w/name).mkdir(exist_ok=True)
    for key in sorted(files):
        file = folder/(key+'.flac')
        assert digest(file)==metadata[key]['hash']
        end = 0
        with sf.SoundFile(file) as src:
            for a,name,row in sorted(files[key]):
                b = row['stop']
                assert end<=a<b<=len(src)
                end = b
                row['audio'] = name+'/'+row['code']+'.pcm'
                src.seek(a)
                buf = src.read(b-a,dtype='int16')[:,0].astype('<i2').tobytes()
                assert len(buf)==2*(b-a)
                row['sha256'] = key_pcm = hashlib.sha256(buf).hexdigest()
                assert key_pcm not in memory
                memory.add(key_pcm)
                path = w/row['audio']
                if path.exists():
                    assert raw(w,row)==buf
                else:
                    path.write_bytes(buf)
    assert len(files)==47


def choose(w):
    meta = roomsource.catalog()['files']
    seen,waves,proof = previous(w,meta)
    print(proof['protected'],proof['recordings'],flush=True)
    candidates = [v for key in sorted(meta) for v in records(w/'a5source',key,meta[key])]
    # Unique normalized content across all past speech panels and training
    # registries, then classify the retained single-speaker population.
    chosen = []
    for row in sorted(candidates,key=lambda z:h('release-selection-'+z['code'])):
        k = h(row['expected'])
        if k not in seen:
            seen.add(k)
            chosen.append(row)
    single = [v for v in chosen if v['voices']==1 and not v['overlap']]
    crossed = [v for v in chosen if v['voices']>=2 and v['overlap']>=.32]
    for v in single:
        v['cue'] = signal(v)
    cues = sorted((v for v in single if v['cue']>=0),key=lambda v:v['cue'])[:MAX_ORAL]
    reserved = {v['code'] for v in cues}
    parts = {QUIET:[v for v in single if v['code'] not in reserved],
             ORAL:cues,MIXED:crossed[:MAX_MIXED]}
    assert len(cues)==MAX_ORAL and len(parts[MIXED])==MAX_MIXED and len(single)>4000
    for name,items in parts.items():
        print(name,len(items),round(sum(z['seconds']for z in items),2),
              len({z['session']for z in items}),Counter(z.get('cue') for z in items),flush=True)
    crop(w,parts,waves,meta)
    for name,items in parts.items():
        summary = dict(total=len(items),seconds=round(sum(z['seconds'] for z in items),6),
                       source=digest(roomsource.META),prior=PREVIOUS,method=digest(Path(__file__)),
                       manifest=fingerprint(items),previous=proof,role=name,
                       sessions=dict(Counter(z['session'] for z in items)),
                       refs=fingerprint([z['expected']for z in items]),
                       audio=fingerprint([z['sha256']for z in items]))
        for k,v in [('manifest',items),('summary',summary)]:
            path = w/name/(k+'.json')
            if path.exists():
                assert load(path)==v
            else:
                save(path,v)
        print(name,summary['manifest'],flush=True)


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('Assertions required')
    choose(Path(sys.argv[1]))
