"""Paired edit and omission metrics. Export only aggregates for real recordings."""
from collections import Counter
from functools import lru_cache
from itertools import groupby
from math import ceil
from pathlib import Path
from statistics import median
import argparse
import hashlib
import json
import re
import sys
import unicodedata

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parent)]
from bench17 import (LEGACY, FRESH, PANELS, TEXT, VERSIONS, read, digest, letters, script_identity,
                     challenge, evidence_id, fingerprint, load, result_file, scenarios)
from quantities import typeset


def neutral(text):
    value = typeset(unicodedata.normalize('NFKC', text).casefold())
    return letters(re.sub(r'(?<=\d)\.(?=\d)', '点', value).replace('%', '百分号'))


@lru_cache(maxsize=32768)
def align(ref, hyp):
    """Unit Levenshtein. Backtrack from the right, diagonal > deletion > insertion.

    Return hypothesis index per reference character (-1 deletion, -2 substitution),
    and extra character counts at each reference boundary, including both ends.
    """
    m, n = len(ref), len(hyp)
    if ref == hyp:
        return 0, tuple(range(m)), (0,) * (m + 1)
    d = [list(range(n + 1))]
    for i, a in enumerate(ref, 1):
        row = [i]
        last = d[-1]
        for j, b in enumerate(hyp, 1):
            row.append(min(last[j-1] + (a != b), last[j] + 1, row[-1] + 1))
        d.append(row)
    idx = [-1] * m
    extra = [0] * (m + 1)
    i, j = m, n
    while i or j:
        if i and j and d[i][j] == d[i-1][j-1] + (ref[i-1] != hyp[j-1]):
            i -= 1
            j -= 1
            idx[i] = j if ref[i] == hyp[j] else -2
        elif i and d[i][j] == d[i-1][j] + 1:
            i -= 1
        else:
            j -= 1
            extra[i] += 1
    return d[m][n], tuple(idx), tuple(extra)


def omissions(idx):
    offset = 0
    for missing, block in groupby(idx, key=lambda v: v == -1):
        size = sum(1 for _ in block)
        if missing and size >= 2:
            yield offset, offset + size
        offset += size


def reference_gaps(row, src_idx):
    # In authored questions, repeated characters can split an actual single
    # removal into multiple runs under an equally short edit alignment.
    if row.get('group', '').startswith('gap'):
        a, b = row['interval']
        return [(a, b)] if b - a >= 2 else []
    return list(omissions(src_idx))


def gap_intervals():
    intervals = {}
    for item in read(HERE / 'challenge17.json')['gaps']:
        left, gap, right = re.split(r'[\[\]]', item)
        start = len(letters(left))
        intervals[left + right] = (start, start + len(gap))
    return intervals


def exact_span(idx, a, b):
    return idx[a] >= 0 and all(idx[j] == idx[a] + j - a for j in range(a + 1, b))


def timing(values):
    v = sorted(x for x in values if x is not None)
    if not v:
        return {}
    return dict(timed=len(v), medianMs=round(median(v), 2), p95Ms=round(v[ceil(.95 * len(v)) - 1], 2))


def measure(rows, label):
    count = Counter()
    times = []
    neutral_edits = neutral_chars = 0
    for row in rows:
        raw, output, answer = row['input'], row['output'][label], row['expected']
        x, hyp, ref = map(letters, (raw, output, answer))
        before, src_idx, initial = align(ref, x)
        after, idx, final = align(ref, hyp)
        spans = reference_gaps(row, src_idx)
        recovered = [exact_span(idx, a, b) for a, b in spans]
        added = sum(max(0, b - a) for a, b in zip(initial, final, strict=True))
        count.update(n=1, characters=len(ref), edits=after, exact=int(not after),
                     clean=int(not before), damage=int(not before and after > 0), changed=int(x != hyp),
                     better=int(before > after), worse=int(before < after), net=before - after, empty=int(not hyp),
                     spans=len(spans), restored=sum(recovered), gapsInRows=int(bool(spans)),
                     restoredInExactRows=len(spans) if after == 0 else 0,
                     longSpans=sum(b-a >= 4 for a, b in spans),
                     longRestored=sum(ok and b-a >= 4 for ok, (a, b) in zip(recovered, spans)),
                     falseInsertions=added, falseInsertionRows=int(added > 0))
        times.append(row['ms'].get(label))
        norm = neutral(answer)
        neutral_edits += align(norm, neutral(output))[0]
        neutral_chars += len(norm)
    assert count['characters'] and count['restored'] <= count['spans']
    return dict(count, cer=round(count['edits'] * 100 / count['characters'], 3),
                neutralCer=round(neutral_edits * 100 / neutral_chars, 3), **timing(times))


def paired(rows, a, b):
    """Paired resampling of utterances, not a speaker-level population estimate."""
    refs = [letters(r['expected']) for r in rows]
    lengths = np.array(list(map(len, refs)))
    def errors(label):
        return np.array([align(ref, letters(r['output'][label]))[0] for ref, r in zip(refs, rows)])
    delta = errors(a) - errors(b)
    rng = np.random.default_rng(171218)
    sample = rng.integers(0, len(rows), (2000, len(rows)))
    values = delta[sample].sum(1) * 100 / lengths[sample].sum(1)
    return dict(wins=int((delta < 0).sum()), losses=int((delta > 0).sum()), ties=int((delta == 0).sum()),
                deltaPp=round(100 * int(delta.sum()) / int(lengths.sum()), 3),
                ci95=np.round(np.quantile(values, [.025, .975]), 3).tolist())


def summaries(rows):
    labels = tuple(rows[0]['output'])
    assert all(set(r['output']) == set(labels) for r in rows)
    return {label: measure(rows, label) for label in labels}


def comparisons(rows):
    pairs = [('1.7', '1.6'), ('1.7', '4B'), ('1.7', 'asr')]
    if 'consensus' in rows[0]['output']:
        pairs.append(('1.7', 'consensus'))
    for mode in ('+audio', '+marked'):
        if '1.7' + mode in rows[0]['output']:
            pairs.extend([('1.7' + mode, '1.6' + mode), ('1.7' + mode, '1.7')])
    return {a + ' vs ' + b: paired(rows, a, b) for a, b in pairs}


def verify_results(work, panel, stage, versions, data, events, meta):
    out = {}
    for version in versions:
        file = result_file(work, version, panel, stage)
        cache = read(file)
        assert cache['version'] == version and cache['drafts'] == fingerprint(data), file
        assert cache['evidence'] == evidence_id(events) and cache['worker']['gpu'], file
        assert set(cache['results']) == set(scenarios(stage, data, version))
        assert all(len(values) == len(next(iter(data.values()))) for values in cache['results'].values())
        worker = {k: v for k, v in cache['worker'].items() if k != 'loadMs'}
        assert meta.setdefault(version, worker) == worker, f'Mixed model or script revision: {file}'
        out[version] = cache['results']
    return out


def common_loss(loss, shared, event):
    """Route among exactly measured single-input runs, without another decode.

    When the reviews agree, the shared run used their first draft. If they do
    not agree, the loss run used the disrupted draft. Always anchor gains and
    omissions to that initial disrupted draft, including for consensus alone.
    """
    a, b = event['views']['acoustic'][0]['heard']
    accepted = bool(letters(a)) and letters(a) == letters(b)
    source = shared if accepted else loss
    assert shared['sha'] == loss['sha'] == event['sha']
    assert source['input'] == (a if accepted else event['truncated']['text'])
    outputs = {'asr': loss['input'], 'consensus': source['input']}
    outputs.update({v: source['output'][v] for v in VERSIONS})
    return dict(loss, output=outputs, ms={v: source['ms'][v] for v in VERSIONS})


def evaluated(work, panel, meta):
    text, records, _ = load(work, panel, 'text')
    outputs = verify_results(work, panel, 'text', VERSIONS, text, None, meta)
    if panel in TEXT:
        rows = challenge(panel)
        intervals = gap_intervals() if panel == 'challenge17' else {}
        for i, row in enumerate(rows):
            if row['input'] in intervals:
                row['interval'] = intervals[row['input']]
            row['output'], row['ms'] = {'asr': row['input']}, {}
            for label, result in outputs.items():
                row['output'][label] = result['text'][i]['text']
                row['ms'][label] = result['text'][i]['ms']
        return {'text': rows}, {'inputs': fingerprint(text), 'references': fingerprint([r['expected'] for r in rows])}
    data, records, ev = load(work, panel, 'audio')
    extra = verify_results(work, panel, 'audio', VERSIONS, data, ev, meta)
    for label, modes in extra.items():
        assert not set(modes).intersection(outputs[label])
        outputs[label].update(modes)
    ids = sorted(r['sha256'] for r in records)
    spec = read(work / (panel + '-asr.json'))
    assert spec['audio'] == fingerprint(ids) and len(ids) == len(set(ids))
    doc = dict(inputs=fingerprint(text), evidence=evidence_id(ev), audio=spec['audio'], backend=spec['backend'],
               references=fingerprint([r['expected'] for r in records]), n=len(records),
               seconds=round(sum(e['end'] for e in ev) / 1000, 3), review=timing(e['views']['extraMs'] for e in ev),
               sharedChanged=sum(letters(a) != letters(b) for a, b in zip(text['small'], data['shared'])))
    if panel in LEGACY:
        doc['sameDrafts'] = spec['sameDrafts']
    rows = {key: [] for key in data}
    for i, (r, event) in enumerate(zip(records, ev, strict=True)):
        for key, drafts in data.items():
            row = dict(input=drafts[i], expected=r['expected'], output={'asr': drafts[i]}, ms={},
                       group=r['group'], sha=r['sha256'], extraMs=event['views']['extraMs'])
            if key == 'loss':
                row['condition'] = event['truncated']['condition']
                row['gap'] = event['truncated']['gap']
            for label, modes in outputs.items():
                for mode, values in modes.items():
                    if mode.partition('+')[0] == key:
                        which = label + mode[len(key):]
                        row['output'][which] = values[i]['text']
                        row['ms'][which] = values[i]['ms']
            rows[key].append(row)
    if 'loss' in data:
        rows['loss-shared'] = [common_loss(r, s, e) for r, s, e in zip(rows['loss'], rows['shared'], ev, strict=True)]
    return rows, doc


def overlap(panel, blocked):
    def known(s):
        return hashlib.sha256(letters(s).encode()).hexdigest() in blocked
    return {key: dict(inputs=sum(known(r['input']) for r in rows), references=sum(known(r['expected']) for r in rows))
            for key, rows in panel.items()}


def save(path, doc):
    path.write_text(json.dumps(doc, indent=2, ensure_ascii=False) + '\n', 'utf8')


def historical_checks(old, summary):
    """Check the actual rerun against published metrics. Never substitute old scores."""
    result = {}
    faithful = read(old / 'faithful.json')
    blind = read(old / 'blind.json')
    for panel in LEGACY:
        for src in ['small', 'large']:
            name = panel + '-' + src
            if panel == 'final16':
                prior = blind[src]['raw']
                previous = prior['faithful']
            else:
                prior = read(old / (name + '.json'))['summary']['all']
                previous = faithful[name]['metrics']
            stats = summary[panel][src]
            result[name] = {label: all(stats[label][k] == v for k, v in row.items())
                            for label, row in [('asr', prior['asr']), ('4B', prior['4B']), ('1.6', previous)]}
    return result


def score(work, old, root):
    if not __debug__:
        raise RuntimeError('Run without -O to enforce benchmark checks')
    registry = {s: set(t) for s, t in read(work / 'pairs17-hashes.json').items()}
    assert not registry['train'].intersection(registry['dev'])
    inputs, models, summary, paired_results, panels = {}, {}, {}, {}, {}
    groups = {'legacy': LEGACY, 'fresh': FRESH, 'all': LEGACY + FRESH,
              'conversation': tuple(p for p in LEGACY + FRESH if not p.startswith('read')),
              'reading': tuple(p for p in LEGACY + FRESH if p.startswith('read'))}
    audio = set()
    for panel in TEXT + PANELS:
        rows, meta = evaluated(work, panel, models)
        meta['overlap'] = {k: overlap(rows, refs) for k, refs in registry.items()}
        inputs[panel] = meta
        if panel in TEXT:
            cases = rows['text']
            split = {'all': cases}
            for group in sorted(set(r['group'] for r in cases)):
                split[group] = [r for r in cases if r['group'] == group]
            if panel == 'challenge17':
                split['gap2-8'] = [r for r in cases if re.fullmatch('gap[2-8]', r['group'])]
                split['intact'] = [r for r in cases if r['group'] in ('clean', 'protected')]
            summary[panel] = {k: summaries(v) for k, v in split.items()}
            paired_results[panel] = {'all': comparisons(cases)}
            save(root / (panel + '.json'), dict(summary=summary[panel], rows=cases))
        else:
            items = {r['sha'] for r in rows['small']}
            assert not audio.intersection(items) and len(items) == len(rows['small'])
            audio.update(items)
            panels[panel] = rows
            groups[panel] = [panel]
    for version, release in [('1.6', old), ('1.7', root)]:
        model = release / 'model'
        config = read(model / 'generator.json')
        assert config['checkpoint'] == models[version]['checkpoint'] and config['version'] == version
        assert models[version]['scripts'] == script_identity(model, version)
        assert all(digest(model / k) == v for k, v in config['files'].items())
    history = {}
    for label, start in [('stress', 0), ('confirm', 32)]:
        chunk = [r for panel in ('session16', 'read16') for r in panels[panel]['loss'][start:start + 32]]
        target = read(old / f'loss-{label}.json')
        assert target['audio'] == fingerprint(sorted(r['sha'] for r in chunk))
        history[label] = target['inputs'] == fingerprint([r['input'] for r in chunk])
    assert not audio.intersection(r['sha256'] for r in read(work / 'actual16' / 'manifest.json'))
    duration = {}
    for group, members in groups.items():
        split = {k: [r for member in members for r in panels[member].get(k, [])]
                 for k in ('small', 'large', 'shared', 'loss')}
        duration[group] = dict(seconds=round(sum(inputs[p]['seconds'] for p in members), 3),
                               review=timing(r['extraMs'] for r in split['small']))
        if split['loss']:
            for mode in ('internal', 'tail'):
                split['loss-' + mode] = [r for r in split['loss'] if r['condition'] == mode]
            split['loss-shared'] = [r for member in members for r in panels[member].get('loss-shared', [])]
        else:
            del split['loss']
        summary[group] = {k: summaries(v) for k, v in split.items()}
        if group in ('legacy', 'fresh', 'all', 'mixed17', 'conversation', 'reading', 'session17', 'read17'):
            paired_results[group] = {k: comparisons(v) for k, v in split.items()}
        print(group, {k: [s['edits'] for s in v.values()] for k, v in summary[group].items()}, flush=True)
    result = dict(models=models, inputs=inputs, legacyLossMatch=history,
                  legacyMetricsMatch=historical_checks(old, summary), duration=duration, recordings=len(audio),
                  scripts={p.name: digest(p) for p in (HERE / 'bench17.py', HERE / 'score17.py',
                            HERE / 'challenge17.json', HERE / 'evidence17.mjs')},
                  trainingRegistry=digest(work / 'pairs17-hashes.json'), summary=summary, paired=paired_results)
    save(root / 'scores17.json', result)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ['work', 'old', 'output']:
        parser.add_argument(name, type=Path)
    opts = parser.parse_args()
    score(opts.work, opts.old, opts.output)
