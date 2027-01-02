"""New utterances after the desktop trial. No recognizer or system predictions.

Ten additional meetings from AISHELL-4, plus a separate AliMeeting
microphone stress set. Never mix the near and distant reference conventions.
"""
import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
import hashlib
import io
from pathlib import Path
import re
import sys
import tarfile
import zlib

HERE = Path(__file__).resolve().parent
sys.path.extend(str(HERE.parent/t)for t in ('release19','advance19','quality19','review19'))
from field19 import data, raw, digest, h, load, fingerprint, save
from download import download, verify
from reserve import prior, GUARD, pool
from pauseclip19 import claim, finish, check
import rooms

META = HERE/'recordings.json'
SAMPLE = 'indoor19'
CHOICE = 'dialoguefix19'
MIXED = 'chorus19'
CLOSE = 'lapel19'
ALL = (SAMPLE,CHOICE,MIXED,CLOSE)
FROZEN = '44002bf2e1603e62f647289819e37b96b833cb3ec75e73764ae3982a0c812a9a'
RATE = 16000


def catalog(w, fetch=False):
    meta = load(META)
    folder = w/'a6source'
    folder.mkdir(exist_ok=True)
    assert meta['rev']=='aada72727856313b19d4a030383c426364931dbf'
    assert len(meta['files'])==10
    for key, entry in meta['files'].items():
        assert re.fullmatch('2020[0-9]{4}_[LMS]_R[0-9]{3}S[0-9]{2}C[0-9]{2}',key)
        prefix = 'train_'+key[9]
        assert entry['path']==prefix+'/wav/'+key+'.flac'
        assert entry['source']==prefix+'/TextGrid/'+key+'.TextGrid'
    for subset, target in meta['prefixes'].items():
        assert subset in ('train_S','train_M','train_L')
        names = {m['source']:k for k,m in meta['files'].items()if m['source'].startswith(subset+'/')}
        if not fetch or all((folder/(k+'.TextGrid')).exists()for k in names.values()):
            continue
        import requests
        for host in ('www.openslr.org','openslr.elda.org','openslr.trmal.net'):
            try:
                url = 'https://'+host+'/resources/111/'+subset+'.tar.gz'
                with requests.get(url,headers={'Range':'bytes=0-6291455'},stream=True,timeout=(12,110))as response:
                    response.raise_for_status()
                    prefix = next(response.iter_content(6291456))
                if hashlib.sha256(prefix).hexdigest()==target:
                    break
            except requests.RequestException:
                pass
        else:
            raise RuntimeError('No verified transcript stream')
        buf = zlib.decompressobj(31).decompress(prefix,70000000)
        with tarfile.open(fileobj=io.BytesIO(buf),mode='r:')as archive:
            for entry in archive:
                if entry.size>5000000:
                    break
                if entry.name not in names or not entry.isfile():
                    continue
                key = names.pop(entry.name)
                content = archive.extractfile(entry).read()
                assert hashlib.sha256(content).hexdigest()==meta['files'][key]['sha']
                dest = folder/(key+'.TextGrid')
                if not dest.is_file():
                    dest.write_bytes(content)
        assert not names
    link = 'https://huggingface.co/datasets/AISHELL/AISHELL-4/resolve/'+meta['rev']+'/'
    with ThreadPoolExecutor(4) as executor:
        for key, entry in meta['files'].items():
            assert digest(folder/(key+'.TextGrid'))==entry['sha']
            path = folder/(key+'.flac')
            if fetch:
                download(path,entry,link,executor)
            assert verify(path,entry)
    return folder, meta['files']


def memory(w,parent,files):
    assert digest(w/'desktop-lock.json')==FROZEN
    # The larger speech training manifest includes source sessions even
    # when a particular CTC training arm selected no turn from them.
    code = re.compile('2020[0-9]{4}_[LMS]_R[0-9]{3}S[0-9]{2}C[0-9]{2}')
    names = set(code.findall((w/'voiceset/manifest.json').read_text('utf8')))
    assert not names.intersection(files)
    earlier, samples, proof = rooms.previous(w,rooms.roomsource.catalog()['files'])
    seen, waves, intervals = prior(w,parent)
    seen.update(earlier)
    waves.update(samples)
    for name in ('fieldtalk19','switchback19','newsample19','fluency19','brief19',*rooms.PANELS):
        for r in data(w,name):
            assert r.get('session') not in files
            seen.add(h(r['expected']))
            waves.add(r['sha256'])
            if 'session' in r and 'start' in r:
                intervals[r['session']].append((r['start']-GUARD,r['stop']+GUARD))
    proof.update(previousClips=len(waves),previousSpeakersFile=digest(w/'voiceset/manifest.json'),
                 excluded=fingerprint(sorted(seen)),waveforms=fingerprint(sorted(waves)))
    return (seen,waves,intervals),proof


def reserve(w,parent,fetch):
    import soundfile
    folder, meta = catalog(w,fetch)
    state,proof = memory(w,parent,meta)
    seen, waves, intervals = state
    samples = [v for k in sorted(meta) for v in rooms.records(folder,k,meta[k])]
    single, group = [],[]
    for row in sorted(samples,key=lambda v:h('unseen-utterance-06/'+v['code'])):
        key = h(row['expected'])
        if key in seen:
            continue
        if row['voices']==1 and row['overlap']==0:
            row['cue'] = rooms.signal(row)
            single.append(row)
        elif row['voices']>1 and row['overlap']>=.32:
            group.append(row)
        else:
            continue
        seen.add(key)
    changes = sorted((z for z in single if z['cue']>=0),key=lambda z:z['cue'])[:320]
    spoken = {v['code']for v in changes}
    parts = {SAMPLE:[v for v in single if v['code']not in spoken],
             CHOICE:changes,MIXED:group[:180]}
    assert len(single)>1050 and len(changes)==320 and len(parts[MIXED])==180
    source = dict(method=digest(Path(__file__)),lock=FROZEN,source=digest(META),
                  guard=proof,criteria='reference only')
    sessions = {}
    for panel, items in parts.items():
        (w/panel).mkdir(exist_ok=True)
        for row in items:
            sessions.setdefault(row['session'],[]).append((row['start'],panel,row))
    assert len(sessions)==10
    for session, ordered in sessions.items():
        edge = 0
        with soundfile.SoundFile(folder/(session+'.flac')) as reader:
            for start,panel,row in sorted(ordered):
                stop=row['stop']
                assert edge<=start<stop<=len(reader)
                edge=stop
                reader.seek(start)
                pcm=reader.read(stop-start,dtype='int16')[:,0].astype('<i2').tobytes()
                assert len(pcm)==2*(stop-start)
                code=hashlib.sha256(pcm).hexdigest()
                assert code not in waves
                waves.add(code)
                row.update(sha256=code,audio=panel+'/'+row['code']+'.pcm')
                dst=w/row['audio']
                if dst.is_file():
                    assert raw(w,row)==pcm
                else:
                    dst.write_bytes(pcm)
    for name,items in parts.items():
        finish(w/name,items,**source)
    # The second source has been used previously in this project. Strictly
    # exclude all used intervals, even on another microphone of the meeting.
    dest = w/CLOSE
    dest.mkdir(exist_ok=True)
    rows=[]
    by_session, by_speaker = Counter(),Counter()
    available = sorted(pool(w,state),key=lambda z:(z['overlap']>.20,h('close-06/'+z['code'])))
    for row in available:
        if (row['overlap']>.80 or by_session[row['session']]>=5
                or by_speaker[row['speaker']]>=3):
            continue
        item = claim(w,row,state,dest)
        if item:
            rows.append(item)
            by_session[row['session']]+=1
            by_speaker[row['speaker']]+=1
        if len(rows)==320:
            break
    assert len(rows)==320
    finish(dest,rows,opportunities=fingerprint(available),**source)
    check(w,CLOSE)
    assert len({h(v['expected'])for k in ALL for v in data(w,k)})==sum(len(data(w,k))for k in ALL)
    for name in ALL:
        info=load(w/name/'summary.json')
        print(name,info['total'],info['seconds'],info['sessions'],digest(w/name/'summary.json'),flush=True)


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('Use assertions')
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('work',type=Path)
    p.add_argument('parent',type=Path)
    p.add_argument('--fetch',action='store_true')
    a=p.parse_args()
    reserve(a.work,a.parent,a.fetch)
