"""Rebuild the 1.7 PCM panels, then sample fresh recordings for text-only trials.

Use the same module paths and dependencies as v17/REPRODUCE.md. Run:
  python corpus_text.py WORK RELEASE_16 RELEASE_17 prepare
  python corpus_text.py WORK RELEASE_16 RELEASE_17 small [PANEL ...]
  python ../v17/drafts17.py WORK RELEASE_16 SAYIT_BIN SAYIT_MODELS PANEL ...
  python corpus_text.py WORK RELEASE_16 RELEASE_17 audit

Selection is independent of ASR and editing. The nine v17 groups retain
their original names. Keep the 96 additional v17 holdout items excluded.
Public source transcripts and audio stay in WORK.
ASCEND (Lovenia et al., CC BY-SA 4.0) adaptations retain the same license.
FLEURS (Google, CC BY 4.0) is used with the original transcripts. See
v17/NOTICE.txt for the revisions and attribution for both corpora.
"""
import argparse
from collections import defaultdict
import os
from pathlib import Path
import random
import subprocess
import sys
import tarfile
import tempfile

from corpus17 import (OLD, NEW, candidates, check, fingerprint, first_takes, h,
                      load, manifest, pcm, pq, sample, save, training)

LEGACY = OLD + NEW
FRESH = ('session18', 'read18', 'mixed18', 'aishell18')
SEED = 171219
HERE = Path(__file__).resolve().parent


def holdout(work, released):
    hidden = [row for i in range(4) for row in manifest(work / 'holdout' / str(i), 'session17')]
    lock = load(released / 'holdout17.json')['lock']
    if fingerprint([(r['code'], r['sha256'], r['expected']) for r in hidden]) != lock['samples']:
        raise ValueError('Unmatched 1.7 holdout')
    return hidden


def prior(work, released):
    return [r for name in LEGACY for r in manifest(work, name)] + holdout(work, released)


def conversations(work, used, denied):
    paths, candidates17 = candidates(work)
    panels = {}
    for name, group, count in [('session18', '对话短句', 40), ('mixed18', '中英混说', 64)]:
        selected = sample(candidates17, used, denied, {group: count}, SEED + len(panels))
        used.extend(selected)
        panels[name] = selected
        (work / name).mkdir(exist_ok=True)
    for prefix, source in paths.items():
        data = pq.read_table(source, columns=['audio'])
        for name, rows in panels.items():
            for row in rows:
                if row['part'] == prefix:
                    path = work / name / (row['code'] + '.pcm')
                    row['sha256'] = pcm(data.slice(row['num'], 1).to_pylist()[0], path)
        del data
    for name, rows in panels.items():
        save(work / name / 'manifest.json', rows)


def readings(work, used, denied):
    # Exclude v1.4–1.7 texts and the v0.4 first takes of the remaining texts.
    excluded = denied | {h(r['original']) for r in manifest(work, 'read-test') + used}
    first = set(first_takes(work / 'mt5').values())
    labels = (work / 'mt5/test.tsv').read_text('utf8').splitlines()
    random.Random(SEED).shuffle(labels)
    picked = {}
    for line in labels:
        row = line.split('\t')
        text = row[2]
        if h(text) in excluded or row[1] in first or not 9 <= len(text) <= 100:
            continue
        if int(row[5]) > 16000 * 21:
            continue
        excluded.add(h(text))
        picked[row[1]] = dict(code='R' + str(len(picked)), original=text, expected=text,
                              source=row[1], gender=row[-1], group='真人朗读')
        if len(picked) == 48:
            break
    dest = work / 'read18'
    dest.mkdir(exist_ok=True)
    with tarfile.open(work / 'test.tar.gz', 'r|gz') as bundle:
        for item in bundle:
            name = Path(item.name).name
            if name not in picked or not item.isfile():
                continue
            row = picked[name]
            path = dest / (row['code'] + '.pcm')
            row['sha256'] = pcm({'audio': {'bytes': bundle.extractfile(item).read()}}, path)
            row['seconds'] = path.stat().st_size / 32000
    if len({r['sha256'] for r in picked.values()}) != 48:
        raise ValueError('Insufficient FLEURS recordings')
    save(dest / 'manifest.json', list(picked.values()))
    used.extend(picked.values())


def decode(work, name):
    """Use the 1.7 draft-only mode even for the new panel names.

    Expose only redacted metadata (clip ID + digest), and link existing PCM
    within WORK so there is no second copy. No review or interruption code runs.
    """
    if name not in LEGACY + FRESH:
        raise ValueError('Unknown test panel')
    path = HERE.parent / 'v17/evidence17.mjs'
    if name in LEGACY:
        subprocess.run(['node', str(path), str(work), '--drafts', name], check=True)
        return
    with tempfile.TemporaryDirectory(dir=work, prefix='drafts-') as stage:
        folder = Path(stage) / 'session17'
        if folder.parent.resolve().parent != work.resolve():
            raise ValueError('Invalid staging path')
        folder.mkdir()
        items = []
        for row in manifest(work, name):
            file = row['code'] + '.pcm'
            if Path(file).name != file:
                raise ValueError('Invalid file name')
            os.link(work / name / file, folder / file)
            items.append(dict(code=row['code'], sha256=row['sha256']))
        save(folder / 'manifest.json', items)
        subprocess.run(['node', str(path), stage, '--drafts', folder.name], check=True)
        (folder / 'asr.json').replace(work / name / 'asr.json')

# Bu et al., AISHELL-1 (2017), OpenSLR 33, Apache 2.0. Official Mandarin
# test split distributed in the Hugging Face Open ASR Leaderboard collection.
# https://www.openslr.org/33  https://huggingface.co/datasets/hf-audio/open-asr-leaderboard-multilingual-datasets
# Only inter-word annotation whitespace is removed. No training or redistribution.
AISHELL_REPO = 'https://huggingface.co/datasets/hf-audio/open-asr-leaderboard-multilingual-datasets/'
AISHELL_REVISION = 'fe1a37252229ee76ae742d62657bd13be1671ad3'
AISHELL = dict(path='data/aishell1/zh_test.parquet', size=1136270149,
               hash='8ea99d4855129d8f813e8a309552aebcb0c57f36380053d20493957c3824ddd6')


def aishell(work, used, denied):
    sys.path.insert(0, str(HERE.parent.parent / 'lite'))
    from download import download, ThreadPoolExecutor
    file = work / 'aishell1.parquet'
    with ThreadPoolExecutor(6) as pool:
        download(file, AISHELL, AISHELL_REPO + 'resolve/' + AISHELL_REVISION + '/', pool)
    bank = defaultdict(list)
    parquet = pq.ParquetFile(file)
    data = parquet.read(columns=['file_name', 'duration', 'text']).to_pylist()
    for index, row in enumerate(data):
        split, speaker, name = row['file_name'].split('/')
        if split != 'test' or not name.startswith('BAC009' + speaker):
            raise ValueError('Unexpected AISHELL source')
        text = ''.join(row['text'].split())
        if 10 <= len(text) <= 48 and 2 <= row['duration'] <= 12:
            bank[speaker].append((index, name, text))
    if len(data) != 7176 or len(bank) != 20:
        raise ValueError('Unexpected AISHELL test partition')
    excluded = denied | {h(r[key]) for r in used for key in ('original', 'expected')}
    rng = random.Random(SEED)
    picked = {}
    for speaker, rows in sorted(bank.items()):
        rng.shuffle(rows)
        count = 0
        for index, name, text in rows:
            if h(text) in excluded:
                continue
            excluded.add(h(text))
            picked[index] = dict(code=Path(name).stem, speaker=speaker, original=text,
                                 expected=text, group='AISHELL-1 朗读')
            count += 1
            if count == 6:
                break
        if count != 6:
            raise ValueError('Insufficient AISHELL recordings')
    dest = work / 'aishell18'
    dest.mkdir(exist_ok=True)
    base = 0
    for i in range(parquet.num_row_groups):
        size = parquet.metadata.row_group(i).num_rows
        targets = [j for j in picked if base <= j < base+size]
        if targets:
            audio = parquet.read_row_group(i, columns=['audio'])
            for j in targets:
                row = picked[j]
                path = dest / (row['code'] + '.pcm')
                row['sha256'] = pcm(audio.slice(j-base, 1).to_pylist()[0], path)
                row['seconds'] = path.stat().st_size / 32000
        base += size
    records = list(picked.values())
    rng.shuffle(records)
    save(dest / 'manifest.json', records)

# Freeze the ordered PCM and reference identities independently of each ASR.
FRESH_DIGEST = 'c6633cf102c260c4bc1e7375d0354ddc1247888d1a83c9ecb82e9fccd1cb74b1'


def audit(work, release, include_drafts=True):
    history = prior(work, release)
    old_inputs = load(release / 'scores17.json')['inputs']
    train = manifest(work, 'actual15')
    seen = {r['sha256'] for r in train + holdout(work, release)}
    speakers = {r['speaker'] for r in train}
    texts = training(work) | {h(r[key]) for r in history for key in ('original', 'expected')}
    identity, panels = {}, {}
    for name in LEGACY + FRESH:
        rows = manifest(work, name)
        refs = [r['expected'] for r in rows]
        details = panels[name] = dict(n=len(rows), audio=fingerprint(sorted(r['sha256'] for r in rows)),
                                       references=fingerprint(refs))
        if name in LEGACY:
            if any(details[key] != old_inputs[name][key] for key in ('n', 'audio', 'references')):
                raise ValueError('Historical audio or transcript mismatch: ' + name)
        else:
            identity[name] = [(r['code'], r['sha256'], r['original'], r['expected']) for r in rows]
            for row in rows:
                pair = {h(row['original']), h(row['expected'])}
                if texts & pair or row.get('speaker') in speakers:
                    raise ValueError('Repeated utterance or training speaker in ' + name)
                texts.update(pair)
        size = 0
        ordered = []
        for row in rows:
            path = work / name / (row['code'] + '.pcm')
            check(path, row['sha256'])
            if row['sha256'] in seen:
                raise ValueError('Repeated PCM in ' + name)
            seen.add(row['sha256'])
            ordered.append(row['sha256'])
            size += path.stat().st_size
        details['seconds'] = size / 32000
        if include_drafts:
            item = load(work / (name + '-asr.json'))
            drafts = item['drafts']
            small = load(work / name / 'asr.json')
            if (item['audio'] != details['audio'] or item['fingerprint'] != fingerprint(drafts)
                    or [r['sha256'] for r in small] != ordered
                    or [r['segments'][0]['text'] for r in small] != drafts['small']
                    or len(drafts['large']) != len(rows)):
                raise ValueError('ASR order, size or digest mismatch: ' + name)
            details['inputs'] = item['fingerprint']
            details['backend'] = item['backend']
            details['empty'] = {k: sum(not s.strip() for s in lines) for k, lines in drafts.items()}
            if name in LEGACY:
                details['sameDrafts'] = details['inputs'] == old_inputs[name]['inputs']
        print(name, details['n'], round(details['seconds'], 3), details.get('sameDrafts'), flush=True)
    if fingerprint(identity) != FRESH_DIGEST:
        raise ValueError('Fresh recordings differ from frozen selection')
    save(work / ('corpus-text.json' if include_drafts else 'panels-text.json'), panels)


def prepare(work, old, release):
    import corpus17
    import holdout17
    work.mkdir(exist_ok=True, parents=True)
    corpus17.fetch(work)
    corpus17.spoken(work, old)
    corpus17.read_panel(work)
    corpus17.audit(work, old)
    holdout17.select(work, release)
    used = prior(work, release)
    denied = training(work)
    conversations(work, used, denied)
    readings(work, used, denied)
    aishell(work, used, denied)
    audit(work, release, include_drafts=False)


if __name__ == '__main__':
    if not __debug__:
        raise RuntimeError('Run with Python assertions enabled')
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ('work', 'old', 'release'):
        parser.add_argument(key, type=Path)
    parser.add_argument('action', choices=('prepare', 'small', 'audit'))
    parser.add_argument('panels', nargs='*')
    args = parser.parse_args()
    if args.action == 'prepare':
        prepare(args.work, args.old, args.release)
    elif args.action == 'small':
        for panel in args.panels or LEGACY + FRESH:
            decode(args.work, panel)
    else:
        audit(args.work, args.release)




