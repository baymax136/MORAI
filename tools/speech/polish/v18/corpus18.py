"""Qwen3-ASR 1.7B single draft, same-input SayIt 4B dictation, offline.

First rebuild the 944 historical clips with
  python ../v17text/corpus_text.py WORK RELEASE_16 RELEASE_17 prepare
Then, with the same import paths as that script plus ../v17text and v18:
  python corpus18.py WORK OUT RELEASE_17 RELEASE_17_TEXT SAYIT_BIN SAYIT_MODELS all
The prepare, drafts and control steps can also be run separately. Use audit
to recheck the recorded artifacts. The initial Vulkan0 run on the RTX 4080
is pinned independently of 1.7's two-decoder combined fingerprint. A new ASR
result that differs from the pinned draft cannot be pooled with this run.

ASCEND (Lovenia et al., CC BY-SA 4.0) adapted transcripts remove 嗯 and 呃
under the same license. FLEURS (Google, CC BY 4.0) uses original transcripts.
AISHELL-1 (Bu et al., OpenSLR 33, Apache 2.0) uses official test utterances
without inter-word spaces. Sources, revisions and checksums are pinned in
corpus17.py and corpus_text.py. Audio, references and hypotheses stay in WORK.
"""
from argparse import ArgumentParser
from contextlib import contextmanager
from hashlib import sha256
from pathlib import Path
import random
import re
import time

import numpy as np
import corpus_text as ct
from bench17 import collect_control, digest
from compare import ASR, TRANSCRIBE, transcribe
from corpus17 import (HELD, blocked, candidates, check, fingerprint, h, load, manifest,
                      pcm, pq, save, training)

SEED = 181218
HISTORY = ct.LEGACY + ('session18', 'read18', 'aishell18', 'mixed18')
NEW = ('session19', 'aishell19')
# Sample across different utterances, not necessarily different test speakers.
SIZES = {'session19': 36, 'aishell19': 120}
NEW_LOCK = 'd8f3a29bcca00d3f31b09950ca12fb4f463f1fe30b4a06819a24cbd7ce927b49'
INPUT_LOCK = '982288e1c5e0540e136ad366ddde051ff7fc1ea25aee4d2c70232322ad587a47'


def write(path, value):
    temporary = path.with_suffix('.pending')
    save(temporary, value)
    temporary.replace(path)


def keys(row):
    return {h(row[key]) for key in ('original', 'expected')}


def conversation(work, excluded, used):
    paths, _ = candidates(work)  # Verifies all five published parquet hashes.
    historic = blocked()
    old_ids = historic | {r['code'] for r in used}
    pool = []
    for part, file in paths.items():
        data = pq.read_table(file, columns=['transcription', 'language', 'duration', 'original_speaker_id'])
        for i, item in enumerate(data.to_pylist()):
            code = part + str(i)
            text = re.sub(r'\s', '', item['transcription'])
            target = re.sub('[嗯呃]+', '', text)
            if code in historic:
                excluded.update([h(text), h(target)])
            speaker = item['original_speaker_id']
            if (code in old_ids or (part.startswith('H') and speaker not in HELD)
                    or item['language'] != 'zh' or not 1.6 <= item['duration'] <= 15
                    or not re.fullmatch('[一-鿿]{6,84}', text) or len(target) < 6):
                continue
            pool.append(dict(code=code, part=part, num=i, original=text, expected=target,
                             speaker=speaker, seconds=item['duration'], group='真人对话'))
    random.Random(SEED).shuffle(pool)
    # Prefer the original 1.7 eligibility. Use 6–7 character turns only if needed.
    pool.sort(key=lambda r: len(r['original']) < 8 or len(r['expected']) < 7)
    result = []
    for r in pool:
        if keys(r) & excluded:
            continue
        excluded.update(keys(r))
        result.append(r)
        if len(result) == SIZES['session19']:
            break
    assert len(result) == SIZES['session19'], len(result)
    dest = work/'session19'
    dest.mkdir(exist_ok=True)
    for part, file in paths.items():
        subset = [r for r in result if r['part'] == part]
        if subset:
            audio = pq.read_table(file, columns=['audio'])
            for r in subset:
                r['sha256'] = pcm(audio.slice(r['num'], 1).to_pylist()[0], dest/(r['code']+'.pcm'))
            del audio
    write(dest/'manifest.json', result)


def readings(work, excluded):
    file = work/'aishell1.parquet'
    check(file, ct.AISHELL['hash'])
    table = pq.ParquetFile(file)
    labels = table.read(columns=['file_name', 'duration', 'text']).to_pylist()
    assert len(labels) == 7176
    rng = random.Random(SEED+1)
    order = list(range(len(labels)))
    rng.shuffle(order)
    grouped = {}
    chosen = {}
    for i in order:
        r = labels[i]
        split, speaker, name = r['file_name'].split('/')
        assert split == 'test' and name.startswith('BAC009'+speaker)
        text = ''.join(r['text'].split())
        if (grouped.get(speaker, 0) == 6 or not 2 <= r['duration'] <= 12
                or not 10 <= len(text) <= 48 or h(text) in excluded):
            continue
        excluded.add(h(text))
        grouped[speaker] = grouped.get(speaker, 0) + 1
        chosen[i] = dict(code=Path(name).stem, speaker=speaker, original=text,
                         expected=text, group='AISHELL-1 朗读')
    assert len(grouped) == 20 and set(grouped.values()) == {6}
    dest = work/'aishell19'
    dest.mkdir(exist_ok=True)
    offset = 0
    for block in range(table.num_row_groups):
        size = table.metadata.row_group(block).num_rows
        indices = [j for j in chosen if offset <= j < offset+size]
        if indices:
            audio = table.read_row_group(block, columns=['audio'])
            for j in indices:
                r = chosen[j]
                path = dest/(r['code']+'.pcm')
                r['sha256'] = pcm(audio.slice(j-offset, 1).to_pylist()[0], path)
                r['seconds'] = path.stat().st_size / 32000
            del audio
        offset += size
    assert offset == len(labels)
    write(dest/'manifest.json', list(chosen.values()))


def previous(args):
    w = args.work
    history = [r for name in HISTORY for r in manifest(w, name)]
    hold = ct.holdout(w, args.release)
    assert len(history) == 944 and len(hold) == 96
    for i, r in enumerate(hold):
        check(w/'holdout'/str(i//24)/'session17'/(r['code']+'.pcm'), r['sha256'])
    previous_rows = history + hold + manifest(w, 'read-test')
    excluded = training(w) | {key for r in previous_rows for key in keys(r)}
    return previous_rows, excluded


def prepare(args):
    used, denied = previous(args)
    conversation(args.work, denied, used)
    readings(args.work, denied)


def audit(args):
    w = args.work
    used, denied = previous(args)
    train = manifest(w, 'actual15')
    speakers = {r['speaker'] for r in train}
    history = load(args.base/'scores-text.json')['inputs']
    prior = {r['sha256'] for r in train + ct.holdout(w, args.release)}
    seen = {r['sha256'] for r in used}
    summary, items = {}, []
    fresh = {}
    for name in HISTORY + NEW:
        rows = manifest(w, name)
        audio = [r['sha256'] for r in rows]
        refs = [r['expected'] for r in rows]
        size = 0
        for r in rows:
            file = w/name/(r['code']+'.pcm')
            check(file, r['sha256'])
            assert file.stat().st_size > 0 and file.stat().st_size % 2 == 0
            size += file.stat().st_size
            assert r['sha256'] not in prior
            prior.add(r['sha256'])
            if name in NEW:
                assert r['sha256'] not in seen and not (keys(r) & denied)
                assert r['speaker'] not in speakers
                denied.update(keys(r))
            items.append(dict(panel=name, code=r['code'], sha256=r['sha256'],
                              expected=r['expected'], fresh=name in NEW))
        meta = summary[name] = dict(n=len(rows), audio=fingerprint(sorted(audio)),
                                    ordered=fingerprint(audio), references=fingerprint(refs),
                                    seconds=size / 32000, fresh=name in NEW)
        if name in HISTORY:
            for key in ('n', 'audio', 'references'):
                assert meta[key] == history[name][key], (name, key)
        else:
            assert len(rows) == SIZES[name]
            meta['speakers'] = len({r['speaker'] for r in rows})
            meta['under8'] = sum(len(r['expected']) < 8 for r in rows)
            fresh[name] = [(r['code'], r['sha256'], r['original'], r['expected']) for r in rows]
            print(name, len(rows), meta['seconds'], 'seconds', flush=True)
    lock = fingerprint(fresh)
    print('new selection', lock, flush=True)
    assert lock == NEW_LOCK
    return items, summary


def drafts(args, items, panels, run):
    w = args.work
    for name, panel in panels.items():
        group = [r for r in items if r['panel'] == name]
        cache = w/name/'qwen18.json'
        source = dict(audio=panel['ordered'], n=len(group), library=TRANSCRIBE, weights=ASR[1])
        if run and not cache.exists():
            chunks, ranges = [], {}
            start = 0
            for i, r in enumerate(group):
                raw = (w/name/(r['code']+'.pcm')).read_bytes()
                assert sha256(raw).hexdigest() == r['sha256']
                audio = np.frombuffer(raw, '<i2').astype(np.float32) / 32768.
                chunks.append(audio)
                ranges[str(i)] = [[start, start + len(audio)]]
                start += len(audio)
            backend, output = transcribe(np.concatenate(chunks), ranges, args)
            assert set(output) == set(ranges)
            lines = [output[str(i)] for i in range(len(group))]
            write(cache, dict(source=source, lines=lines, backend=backend, inputs=fingerprint(lines)))
        saved = load(cache)
        lines = saved['lines']
        assert saved['source'] == source and saved['inputs'] == fingerprint(lines)
        assert saved['backend'] and 'cpu' not in saved['backend'].lower()
        for r, text in zip(group, lines, strict=True):
            r['input'] = text
        panel.update(backend=saved['backend'], inputs=fingerprint(lines),
                     empty=sum(not x.strip() for x in lines))
        print('ASR', name, len(lines), panel['backend'], panel['inputs'], flush=True)
    actual = fingerprint([r['input'] for r in items])
    if actual != INPUT_LOCK:
        raise ValueError('ASR output differs from the frozen 1.8 inputs: ' + actual)
    if run:
        write(w/'drafts18.json', items)
    assert load(w/'drafts18.json') == items


@contextmanager
def exclusive(work):
    lock = work/'gpu-4B.lock'
    while True:
        try:
            lock.mkdir()
            break
        except FileExistsError:
            time.sleep(2)
    try:
        yield
    finally:
        lock.rmdir()


def controls(args, items, panels, run):
    w = args.work
    inputs = {str(i):r['input'] for i, r in enumerate(items)}
    path = w/'control18.json'
    if run:
        print('waiting for 4B', len(inputs), flush=True)
        with exclusive(w):
            print('4B started', flush=True)
            outputs, model = collect_control(args, inputs)
        lines = [outputs[i]['text'] if x.strip() else '' for i, x in inputs.items()]
        model.pop('loadMs', None)
        write(path, dict(inputs=fingerprint(inputs), lines=lines, control=fingerprint(lines), model=model))
    cache = load(path)
    assert cache['inputs'] == fingerprint(inputs) and cache['control'] == fingerprint(cache['lines'])
    assert cache['model'] == load(args.base/'scores-text.json')['models']['4B']
    for r, text in zip(items, cache['lines'], strict=True):
        r['control'] = text
    # The full 1.8 training registry is available after training. Selection above
    # is independent of it and of recognition, and includes raw training text checks.
    registry = w/'registry18.json'
    overlap = {}
    if registry.exists():
        assert digest(registry) == load(w/'train18.json')['registry']
        for split, hashes in load(registry).items():
            known = set(hashes)
            overlap[split] = {field:sum(h(r[field]) in known for r in items)
                              for field in ('input', 'expected')}
            assert not overlap[split]['expected']
    for name, panel in panels.items():
        panel['control'] = fingerprint([r['control'] for r in items if r['panel'] == name])
    if run:
        write(w/'voice18.json', items)
    assert load(w/'voice18.json') == items
    summary = dict(n=len(items), fresh=sum(r['fresh'] for r in items), panels=panels,
                   seconds=sum(p['seconds'] for p in panels.values()),
                   asr=dict(model=ASR[0], weights=ASR[1], library=TRANSCRIBE),
                   sayit=cache['model'], seed=SEED, selection=NEW_LOCK,
                   registry=digest(registry) if registry.exists() else None, overlap=overlap,
                   holdout=load(w/'holdout/lock.json')['samples'], holdoutExcluded=96,
                   inputs=fingerprint([r['input'] for r in items]),
                   references=fingerprint([r['expected'] for r in items]),
                   control=cache['control'], voice=fingerprint(items), script=digest(Path(__file__)))
    args.out.mkdir(exist_ok=True, parents=True)
    if run:
        write(args.out/'corpus18.json', summary)
    assert load(args.out/'corpus18.json') == summary
    print('voice18 ready', summary['n'], summary['fresh'], summary['voice'], flush=True)


def main():
    if not __debug__:
        raise RuntimeError('Do not disable assertions')
    cli = ArgumentParser(description=__doc__)
    for name in ('work', 'out', 'release', 'base', 'bin', 'sayit'):
        cli.add_argument(name, type=Path)
    cli.add_argument('action', choices=('prepare', 'drafts', 'control', 'audit', 'all'))
    args = cli.parse_args()
    args.root = args.bin
    if args.action in ('all', 'prepare'):
        prepare(args)
    items, panels = audit(args)
    if args.action == 'prepare':
        return
    drafts(args, items, panels, args.action in ('all', 'drafts'))
    if args.action != 'drafts':
        controls(args, items, panels, args.action != 'audit')


if __name__ == '__main__':
    main()
