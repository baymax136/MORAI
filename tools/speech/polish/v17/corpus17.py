"""Recreate the 1.6 panels and select new recordings before seeing any ASR.

ASCEND (Lovenia et al., CC BY-SA 4.0) references remove 嗯 and 呃, as in
1.6; these adaptations remain CC BY-SA 4.0. FLEURS (Google, CC BY 4.0)
uses the original transcripts. No source audio is part of the release.
"""
import argparse
import hashlib
from pathlib import Path
import random
import re
import tarfile

import pyarrow.parquet as pq

from conversations import BLOCKS
from controls15 import fingerprint
from corpus15 import (HELD, KEEP, REPAIR, PAST, PRIOR, LAST, V12, V13, LABELS,
                      FILES, h, load, pcm, save)
from field import examples as first_takes

OLD = ('session15', 'read15', 'session16', 'read16', 'reserve16', 'final16')
NEW = ('session17', 'read17', 'mixed17')
SEED = 171218
# Includes item order: the interruption simulation depends on the row index.
PANEL_DIGEST = '7cd5889a441ef56416fa56a11576a7853d131d4594ad570e27414ec67b170236'


def manifest(work, name):
    return load(work / name / 'manifest.json')


def check(path, expected):
    with path.open('rb') as src:
        if hashlib.file_digest(src, 'sha256').hexdigest() != expected:
            raise ValueError(f'Incorrect data: {path.name}')


def training(work):
    excluded = {h(x) for x in load(work / 'speech-train.json')}
    for split in ['train', 'dev']:
        lines = (work / f'mt5/{split}.tsv').read_text('utf8').splitlines()
        excluded.update(h(line.split('\t')[2]) for line in lines)
    return excluded


def read_panel(work):
    archive = work / 'test.tar.gz'
    labels = (work / 'mt5/test.tsv').read_bytes()
    check(archive, '09d19ad18f5d7e91076880807e866cd16abd924c7052b55f71cdae91714fc166')
    if hashlib.sha1(b'blob 491487\0' + labels).hexdigest() != '3c520b03f63be24c7096021605a95a351038d541':
        raise ValueError('Incorrect FLEURS test labels')
    seen = training(work)
    # Versions 0.3/0.4 used the first available recording of each test text.
    # Their 349 texts cover the split but there are alternate recordings.
    old_recordings = set(first_takes(work / 'mt5').values())
    for name in ('read-test', 'read15', 'read16'):
        seen.update(h(r['original']) for r in manifest(work, name))
    chosen = {}
    rows = [line.split('\t') for line in labels.decode().splitlines()]
    random.Random(SEED).shuffle(rows)
    for row in rows:
        text = row[2]
        if row[1] in old_recordings or h(text) in seen or int(row[5]) > 16000 * 19:
            continue
        if not re.fullmatch(r"""[一-鿿0-9a-zA-Z，。！？；、：”“·（）.‘’…—《》,:"%()\[\]/\s-]{9,90}""", text):
            continue
        if sum(r['gender'] == row[-1] for r in chosen.values()) >= 32:
            continue
        seen.add(h(text))
        chosen[row[1]] = dict(code=f'R{len(chosen)}', source=row[1], original=text, expected=text,
                              group='真人朗读', gender=row[-1])
        if len(chosen) == 64:
            break
    dest = work / 'read17'
    dest.mkdir(exist_ok=True)
    with tarfile.open(archive, 'r|gz') as contents:
        for item in contents:
            name = Path(item.name).name
            if name not in chosen or not item.isfile():
                continue
            row = chosen[name]
            path = dest / (row['code'] + '.pcm')
            raw = contents.extractfile(item).read()
            row['sha256'] = pcm({'audio': {'bytes': raw}}, path)
            row['seconds'] = path.stat().st_size / 32000
    if len({r['sha256'] for r in chosen.values()}) != 64:
        raise ValueError('Insufficient FLEURS recordings')
    save(dest / 'manifest.json', list(chosen.values()))


def blocked():
    historic = [KEEP, REPAIR]
    for catalog in (PAST, PRIOR, LAST, V12, V13, LABELS):
        historic.extend(catalog.values())
    return {entry.split(':')[0] for entry in ' '.join(historic).split()}


def candidates(work):
    paths = {}
    corpus = [('T', 'ascend', FILES['T'][2]), ('V', 'val', FILES['V'][2])]
    corpus += [(f'H{i}-', f'conversation-{i}', digest) for i, (_, digest) in enumerate(BLOCKS)]
    skip = blocked()
    rows = []
    for prefix, name, digest in corpus:
        path = paths[prefix] = work / (name + '.parquet')
        check(path, digest)
        data = pq.read_table(path, columns=['transcription', 'language', 'duration', 'original_speaker_id'])
        for i, record in enumerate(data.to_pylist()):
            speaker = record['original_speaker_id']
            code = prefix + str(i)
            if code in skip or (prefix.startswith('H') and speaker not in HELD):
                continue
            if not 1.6 <= record['duration'] <= 15:
                continue
            mixed = record['language'] == 'mixed'
            x = re.sub(r'\s', '', record['transcription'])
            if mixed:
                if (not re.fullmatch(r"[一-鿿a-zA-Z']{9,84}", x)
                        or len(re.findall('[一-鿿]', x)) < 6 or not re.search('[a-zA-Z]{2}', x)):
                    continue
                x = record['transcription'].strip()
                group = '中英混说'
            elif record['language'] != 'zh' or not re.fullmatch('[一-鿿]{8,84}', x):
                continue
            y = re.sub('[嗯呃]+', '', x)
            if len(y) < 7:
                continue
            if not mixed:
                group = '对话短句' if len(y) < 18 else '对话长句'
            rows.append(dict(code=code, part=prefix, num=i, original=x, expected=y, group=group,
                             speaker=speaker, seconds=record['duration']))
    return paths, rows


def sample(rows, previous, excluded, counts, seed):
    rng = random.Random(seed)
    skip = {r['code'] for r in previous}
    seen = excluded | {h(r[key]) for r in previous for key in ('original', 'expected')}
    result = []
    for group, count in counts.items():
        pool = [r for r in rows if r['group'] == group and r['code'] not in skip and
                h(r['original']) not in seen and h(r['expected']) not in seen]
        print(group, 'eligible', len(pool), 'requested', count, flush=True)
        rng.shuffle(pool)
        for candidate in pool:
            keys = {h(candidate[key]) for key in ('original', 'expected')}
            if keys & seen:
                continue
            seen |= keys
            result.append(candidate)
            count -= 1
            if not count:
                break
        if count:
            raise ValueError(f'Missing {count} recordings in {group}')
    return result


def check_legacy(previous, name, rows):
    archived = load(previous / ('blind.json' if name == 'final16' else name + '-small.json'))
    if fingerprint(sorted(r['sha256'] for r in rows)) != archived['audio']:
        raise ValueError('Unmatched 1.6 recording set: ' + name)


def spoken(work, previous):
    paths, rows = candidates(work)
    used = manifest(work, 'session15') + manifest(work, 'session16')
    panels = {}
    # Recover the historical draw order from the two seeds. The old exclusion
    # list of synthetic edits is unnecessary here: enforce the published digest
    # of the actually selected PCM set before accepting either historical draw.
    for name, size, seed in [('reserve16', 40, 161219), ('final16', 24, 161220)]:
        chosen = sample(rows, used, {h(x) for x in load(work / 'speech-train.json')},
                        {'对话短句': size, '对话长句': size}, seed)
        panels[name] = chosen
        used += chosen
    excluded = training(work)
    panels['session17'] = sample(rows, used, excluded, {'对话短句': 120, '对话长句': 24}, SEED)
    panels['mixed17'] = sample(rows, used + panels['session17'], excluded, {'中英混说': 48}, SEED + 1)
    for name in panels:
        (work / name).mkdir(exist_ok=True)
    for prefix, source in paths.items():
        audio = pq.read_table(source, columns=['audio'])
        for name, selected in panels.items():
            for row in selected:
                if row['part'] != prefix:
                    continue
                path = work / name / (row['code'] + '.pcm')
                row['sha256'] = pcm(audio.slice(row['num'], 1).to_pylist()[0], path)
        del audio
    for name, selected in panels.items():
        if name in OLD:
            check_legacy(previous, name, selected)
        save(work / name / 'manifest.json', selected)


def audit(work, previous):
    excluded = training(work)
    train = manifest(work, 'actual15')
    speakers = {r['speaker'] for r in train}
    seen = {r['sha256'] for r in train}
    report, identity = {}, {}
    for name in OLD + NEW:
        rows = manifest(work, name)
        identity[name] = [(r['code'], r['sha256'], r['original'], r['expected']) for r in rows]
        if name in OLD:
            check_legacy(previous, name, rows)
        keys = {h(r[key]) for r in rows for key in ('original', 'expected')}
        if name in NEW and keys & excluded:
            raise ValueError('Text contamination: ' + name)
        excluded |= keys
        length = 0
        for r in rows:
            path = work / name / (r['code'] + '.pcm')
            check(path, r['sha256'])
            if r['sha256'] in seen or r.get('speaker') in speakers:
                raise ValueError('Audio contamination: ' + name)
            seen.add(r['sha256'])
            length += path.stat().st_size
        report[name] = dict(count=len(rows), seconds=length / 32000,
                            audio=fingerprint(sorted(r['sha256'] for r in rows)),
                            references=fingerprint([r['expected'] for r in rows]))
        print(name, len(rows), length / 32000, flush=True)
    if fingerprint(identity) != PANEL_DIGEST:
        raise ValueError('Unexpected benchmark ordering, labels, or PCM')
    save(work / 'panels17.json', report)


def fetch(work):
    from train import fetch as fetch_text
    import conversations, talk, readings14, corpus15, speech16, read15, read16
    fetch_text(work / 'mt5', True, True)
    conversations.get(work)
    talk.prepare(work)
    readings14.prepare(work, 'test')
    corpus15.conversation(work)
    speech16.generate(work)
    read15.prepare(work)
    read16.prepare(work)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('work', type=Path)
    parser.add_argument('previous', type=Path, help='MORAI-Polish 1.6 release root')
    parser.add_argument('--prepared', action='store_true', help='Reuse the previous verified source files')
    args = parser.parse_args()
    if not args.prepared:
        fetch(args.work)
    spoken(args.work, args.previous)
    read_panel(args.work)
    audit(args.work, args.previous)
