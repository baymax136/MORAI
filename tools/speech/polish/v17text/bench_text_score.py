"""Aggregate matched text-only runs. Real prompts, reference text and PCM stay in WORK."""
from argparse import ArgumentParser
from collections import Counter
from difflib import SequenceMatcher
import hashlib
import json
from pathlib import Path
import re
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from bench_text import (ACTORS, BLIND, OLD, WRITTEN, batch, cache, digest, fingerprint,
                        letters, read, save, script_identity)
from contrast import key
from intent17 import checks
from score17 import (align, exact_span, measure, neutral, omissions, overlap,
                     paired, timing)
from stress import LOCK

EXTRA = ('session18', 'read18', 'aishell18', 'mixed18')
VOICE = OLD + EXTRA
LABELS = ('asr', '4B', '1.7', '1.7-revision', 'text', 'text-revision')


def read_runs(work, panel, data, versions, meta, speed=False):
    results = {}
    keys = {f'{k}/{i}' for k in data for i in range(len(data[k]))}
    for v in versions:
        saved = read(cache(work, panel, v, speed))
        assert fingerprint(data) == saved['inputs'] and saved['worker']['gpu']
        worker = {k: val for k, val in saved['worker'].items() if k != 'loadMs'}
        assert worker == meta.setdefault(v, worker), f'Runtime changed for {v} in {panel}'
        assert keys == set(saved['rows'])
        results[v] = saved['rows']
    return results


def read_panel(work, panel, meta, versions=ACTORS):
    drafts, records = batch(work, panel, HERE / 'blind_text.json')
    text = panel in WRITTEN
    outputs = read_runs(work, panel, drafts, versions, meta)
    info = dict(n=len(records), inputs=fingerprint(drafts),
                references=fingerprint([r['expected'] for r in records]))
    if not text:
        folder = work / panel
        ids = []
        samples = 0
        for r in records:
            path = folder / (r['code'] + '.pcm')
            assert digest(path) == r['sha256']
            ids.append(r['sha256'])
            samples += path.stat().st_size // 2
        assert len(ids) == len(set(ids))
        info.update(seconds=round(samples/16000, 4), audio=fingerprint(sorted(ids)))
    groups = {}
    for src, prompts in drafts.items():
        rows = []
        for i, (x, r) in enumerate(zip(prompts, records, strict=True)):
            origin = r.copy() if text else dict(group=r['group'], expected=r['expected'], sha=r['sha256'])
            origin.update(input=x, output={'asr': x}, ms={})
            for v in versions:
                result = outputs[v][f'{src}/{i}']
                origin['output'][v] = result['text']
                origin['ms'][v] = result['ms']
                if v != '4B':
                    origin['output'][v+'-revision'] = result['revision']
            rows.append(origin)
        groups[src] = rows
    return groups, info


def legacy_errors(work, old):
    """For diagnosis during development only. Never include fresh utterances or the blind fixture."""
    reference = read(old / 'scores17.json')
    meta, rows, done = {}, [], []
    for panel in OLD:
        if not cache(work, panel, '1.7').exists():
            continue
        group, info = read_panel(work, panel, meta, ('1.7',))
        expected = reference['inputs'][panel]
        assert all(info[k] == expected[k] for k in ('inputs', 'references', 'audio'))
        done.append(panel)
        for src, records in group.items():
            for i, r in enumerate(records):
                x, ref, out = r['input'], r['expected'], r['output']['1.7']
                before, after = (align(letters(ref), letters(t))[0] for t in (x, out))
                if before or after or letters(out) != letters(x):
                    rows.append(dict(panel=panel, source=src, i=i, input=x, expected=ref, output=out,
                                     editsBefore=before, editsAfter=after, delta=after-before))
    destination = work / 'legacy-errors-text.json'
    temp = destination.with_suffix('.pending')
    save(temp, dict(complete=done, rows=rows))
    temp.replace(destination)
    print('Historical diagnostic:', len(done), len(rows), flush=True)
    return len(done)


def regressions(work):
    """Temporary only. Keep all changed decisions to inspect ties and offsetting errors."""
    done = []
    details, meta = [], {}
    for panel in WRITTEN + VOICE:
        if not all(cache(work, panel, actor).exists() for actor in ('1.7', 'text')):
            continue
        group, _ = read_panel(work, panel, meta, ('1.7', 'text'))
        done.append(panel)
        for src, records in group.items():
            for i, r in enumerate(records):
                ref, x = r['expected'], r['input']
                def loss(value, norm=letters):
                    return align(norm(ref), norm(value))[0]
                for mode in ('', '-revision'):
                    first, second = (r['output'][v+mode] for v in ('1.7', 'text'))
                    if letters(first) == letters(second):
                        continue
                    start, before, after = loss(x), loss(first), loss(second)
                    details.append(dict(panel=panel, source=src, i=i, group=r['group'],
                                        mode=mode[1:] or 'faithful', input=x, expected=ref, old=first, new=second,
                                        editsInput=start, editsOld=before, editsNew=after, delta=after-before,
                                        normalizedDelta=loss(second, neutral)-loss(first, neutral),
                                        newDamage=not start and not before and after > 0,
                                        newWorse=after > start >= before))
    details.sort(key=lambda r: (-int(r['newDamage']), -r['delta'], r['panel'], r['i']))
    output = work / 'text-regressions.json'
    temp = output.with_suffix('.pending')
    save(temp, dict(complete=done, rows=details))
    temp.replace(output)
    print('Reviewed panels:', len(done), 'changed:', len(details), 'regressed:',
          sum(r['delta'] > 0 for r in details), flush=True)


def natural(rows, norm):
    """Deletion runs from a single optimal alignment. The other ASR is diagnostic only."""
    result = Counter()
    for r in rows:
        answer, draft = map(norm, (r['expected'], r['input']))
        tracks = {k: align(answer, norm(t))[1] for k, t in r['output'].items()}
        other = align(answer, norm(r['other']))[1]
        spans = list(omissions(align(answer, draft)[1]))
        result['affectedRows'] += int(bool(spans))
        for start, end in spans:
            part = answer[start:end]
            is_han = re.fullmatch('[一-鿿]+', part) is not None
            result.update(n=1, characters=len(part), han=int(is_han), long=int(len(part) >= 4),
                          alphanumeric=int(bool(re.search('[a-z0-9]', part))),
                          otherASR=int(exact_span(other, start, end)))
            for label, track in tracks.items():
                ok = exact_span(track, start, end)
                result[label] += int(ok)
                result[label+'Han'] += int(ok and is_han)
                result[label+'Long'] += int(ok and len(part) >= 4)
    return dict(result)


def cause(draft, result):
    if neutral(draft) == neutral(result):
        return 'numberFormat'
    a, b = map(letters, (draft, result))
    tags = SequenceMatcher(None, a, b, autojunk=False).get_opcodes()
    if all(tag == 'equal' or (tag == 'delete' and re.fullmatch('[嗯呃啊唔哦哎]+', a[i:j]))
           for tag, i, j, _, _ in tags):
        return 'hesitation'
    if len(a) == len(b):
        return 'substitution'
    return 'longer' if len(b) > len(a) else 'shorter'


def impact(rows, label):
    result = {}
    for r in rows:
        draft, answer, text = r['input'], r['expected'], r['output'][label]
        a, b, ref = map(letters, (draft, text, answer))
        if a == b:
            continue
        before, after = align(ref, a)[0], align(ref, b)[0]
        result.setdefault(cause(draft, text), Counter()).update(
            changed=1, gain=max(0, before-after), lost=max(0, after-before),
            worse=int(after > before), better=int(after < before), damage=int(not before and after > 0))
    return result


def metric(rows, label):
    result = measure(rows, label)
    result['corrected'] = result['exact'] - result['clean'] + result['damage']
    result['retained'] = result['clean'] - result['damage']
    result['initialErrors'] = result['n'] - result['clean']
    probes = [r for r in rows if 'patterns' in r]
    if probes:
        tests = [checks(r['output'][label], r['patterns'], r['obsolete']) for r in probes]
        result.update(factsN=len(tests), facts=sum(t[0] for t in tests), resolved=sum(t[1] for t in tests))
    return result


def metrics(rows):
    return {label: metric(rows, label) for label in LABELS}


def intervals(rows):
    pairs = [('text', '1.7'), ('text', '4B'), ('text', 'asr'),
             ('text-revision', '1.7-revision'), ('text-revision', '4B'), ('text-revision', 'text')]
    return {a+' vs '+b: paired(rows, a, b) for a, b in pairs}


def sections(rows):
    groups = {'all': rows}
    for k in sorted({r['group'] for r in rows}):
        groups[k] = [r for r in rows if r['group'] == k]
    if 'gap2' in groups:
        groups['gap2-8'] = [r for r in rows if re.fullmatch('gap[2-8]', r['group'])]
        groups['gap4-8'] = [r for r in rows if re.fullmatch('gap[4-8]', r['group'])]
        groups['context'] = [r for r in rows if r['group'] in ('homophone', 'semantic')]
        groups['cleanOnly'] = [r for r in rows if letters(r['input']) == letters(r['expected'])]
        # Exclude explicit revision from the faithful transcription subset.
        groups['dictation'] = [r for r in rows if r['group'] != 'revision']
    return groups


def guard(rows):
    records = {}
    for tag, cases in sections(rows).items():
        records[tag] = {}
        for label in LABELS:
            counter = Counter()
            for r in cases:
                x, y, out = r['input'], r['expected'], r['output'][label]
                same = (out == y if r['group'] == 'literal' else key(out) == key(y))
                counter.update(n=1, preserved=int(LOCK.findall(x) == LOCK.findall(out)), exact=int(same))
            records[tag][label] = counter
    items = [(r['group'], r['input'], r['expected']) for r in rows]
    return dict(n=len(rows), distinct=len({r['input'] for r in rows}), summary=records,
                casesSHA256=hashlib.sha256(json.dumps(items, ensure_ascii=False).encode()).hexdigest())


def compatible(old, summary, info, groups, workers):
    archive = read(old / 'scores17.json')
    checks = {}
    for label in ('1.7', '4B'):
        assert all(workers[label][k] == v for k, v in archive['models'][label].items())
    for panel in OLD:
        assert all(archive['inputs'][panel][k] == info[panel][k] for k in ('inputs', 'audio', 'references'))
        for key in ('small', 'large'):
            for label in ('asr', '1.7', '4B'):
                ref = archive['summary'][panel][key][label]
                checks[f'{panel}/{key}/{label}'] = all(summary[panel][key][label][k] == v for k, v in ref.items()
                                                          if k not in ('medianMs', 'p95Ms'))
    for panel, rows in groups.items():
        if panel in ('blind', 'guard'):
            continue
        if panel in ('challenge16', 'challenge17', 'intent17'):
            previous = read(old / (panel + '.json'))['rows']
        else:
            previous = read(old / 'revisions17.json')['rows' if panel == 'corrections17' else 'confirmationRows']
        assert all(r['input'] == a['input'] and r['expected'] == a['expected']
                   for r, a in zip(rows, previous, strict=True))
        for label in ('1.7', '4B'):
            checks[panel+'/'+label] = all(r['output'][label] == a['output'][label] for r, a in zip(rows, previous))
    final = read(old / 'final-revision.json')
    assert final['revision'] == workers['1.7']['revision']
    for panel, tag in [('intent17', 'previousRows'), ('corrections17', 'rows'), ('confirmation17', 'confirmationRows')]:
        prior = final[tag]['all']['release']
        checks[panel+'/1.7-revision'] = all(summary[panel]['all']['1.7-revision'][k] == value
                                           for k, value in prior.items())
    return checks


def validate_models(old, output, workers):
    for actor, root in [('1.7', old), ('text', output)]:
        model = root / 'model'
        info = read(model / 'generator.json')
        assert workers[actor]['checkpoint'] == info['checkpoint']
        assert workers[actor]['scripts'] == script_identity(model, actor)
        assert all(digest(model / file) == code for file, code in info['files'].items())
    assert digest(old / 'revision17.py') == workers['1.7']['revision']
    assert digest(output / 'model' / 'spoken17.py') == workers['text']['revision']


def report(work, old, output):
    summary, paired_scores, specs, workers, text, audio = {}, {}, {}, {}, {}, {}
    registry = {k: set(v) for k, v in read(work / 'text-registry.json').items()}
    assert not registry['train'] & registry['dev']
    corpus = read(work / 'corpus-text.json')
    assert set(corpus) == set(VOICE)
    all_ids = set()
    for panel in WRITTEN + VOICE:
        cohorts, spec = read_panel(work, panel, workers)
        spec['overlap'] = {k: overlap(cohorts, blocked) for k, blocked in registry.items()}
        specs[panel] = spec
        if panel == 'guard':
            suite = guard(cohorts['text'])
            archived = read(old / 'guard.json')
            assert all(suite[k] == archived[k] for k in ('n', 'distinct', 'casesSHA256'))
            suite['previousMatch'] = all(suite['summary'][tag]['1.7'] == fields
                                         for tag, fields in archived['suites'].items())
            save(output / 'guard-text.json', suite)
            continue
        if panel in WRITTEN:
            rows = text[panel] = cohorts['text']
            subset = sections(rows)
            summary[panel] = {k: metrics(v) for k, v in subset.items()}
            paired_scores[panel] = {k: intervals(v) for k, v in subset.items()
                                    if k in ('all', 'dictation', 'gap2-8', 'context', 'revision', 'preserve')}
            for row in rows:
                if 'patterns' in row:
                    key = {k: checks(v, row['patterns'], row['obsolete']) for k, v in row['output'].items()}
                    row['facts'] = {k: v[0] for k, v in key.items()}
                    row['resolved'] = {k: v[1] for k, v in key.items()}
            save(output / f'{panel}-text.json', dict(rows=rows, summary=summary[panel]))
        else:
            manifest = corpus[panel]
            assert all(spec[k] == manifest[k] for k in ('n', 'inputs', 'audio', 'references'))
            assert abs(spec['seconds'] - manifest['seconds']) < .001
            spec.update(backend=manifest['backend'], empty=manifest['empty'])
            ids = {r['sha'] for r in cohorts['small']}
            assert not all_ids.intersection(ids)
            all_ids.update(ids)
            for a, b in zip(cohorts['small'], cohorts['large'], strict=True):
                a['other'], b['other'] = b['input'], a['input']
            audio[panel] = cohorts
    validate_models(old, output, workers)
    old_zh = tuple(p for p in OLD if not p.startswith('mixed'))
    new_zh = tuple(p for p in EXTRA if not p.startswith('mixed'))
    groups = dict(legacy=old_zh, fresh=new_zh, all=old_zh+new_zh, legacyAll=OLD, freshAll=EXTRA,
                  mixed=('mixed17', 'mixed18'), combined=VOICE,
                  conversation=tuple(p for p in old_zh+new_zh if not p.startswith(('read', 'aishell'))),
                  reading=tuple(p for p in old_zh+new_zh if p.startswith(('read', 'aishell'))))
    groups.update({name: (name,) for name in VOICE})
    natural_scores, changes, duration = {}, {}, {}
    for group, names in groups.items():
        duration[group] = round(sum(specs[k]['seconds'] for k in names), 3)
        subset = {src: [row for name in names for row in audio[name][src]] for src in ('small', 'large')}
        summary[group] = {src: metrics(rows) for src, rows in subset.items()}
        paired_scores[group] = {src: intervals(rows) for src, rows in subset.items()}
        natural_scores[group] = {src: dict(raw=natural(rows, letters), normalized=natural(rows, neutral))
                                 for src, rows in subset.items()}
        changes[group] = {src: {v: impact(rows, v) for v in LABELS if v != 'asr'} for src, rows in subset.items()}
        print(group, {src: {k: s['edits'] for k, s in data.items()} for src, data in summary[group].items()}, flush=True)
    matches = compatible(old, summary, specs, text, workers)
    previous = {letters(r['input']) for key, rows in text.items() if key != 'blind' for r in rows}
    assert not any(letters(r['input']) in previous for r in text['blind'])
    assert not any(pair['references'] for k in EXTRA + ('blind',)
                   for stage in specs[k]['overlap'].values() for pair in stage.values())
    save(output/'natural-text.json', natural_scores)
    save(output/'impact-text.json', changes)
    save(output/'scores-text.json', dict(inputs=specs, recordings=len(all_ids), duration=duration, models=workers,
         registry=digest(work/'text-registry.json'), blind=BLIND, legacyChecks=matches, summary=summary,
         paired=paired_scores, groups=groups, scripts={p.name: digest(p) for p in HERE.glob('bench_text*.py')}))


def latency(work, output):
    panel = 'blind'
    drafts, _ = batch(work, panel, HERE / 'blind_text.json')
    models = {}
    before = read_runs(work, panel, drafts, ACTORS, models)
    after = read_runs(work, panel, drafts, ACTORS, models, True)
    result = {}
    for v in ACTORS:
        result[v] = dict(**timing(item['ms'] for item in after[v].values()),
                         changedOutputs=sum(item['text'] != before[v][k]['text'] for k, item in after[v].items()))
    save(output/'latency-text.json', dict(summary=result, workers=models, inputs=fingerprint(drafts)))
    print(result)


if __name__ == '__main__':
    if not __debug__:
        raise RuntimeError('Run without -O')
    parser = ArgumentParser(description=__doc__)
    parser.add_argument('work', type=Path)
    parser.add_argument('old', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--legacy-errors', action='store_true')
    parser.add_argument('--regressions', action='store_true')
    parser.add_argument('--latency', action='store_true')
    args = parser.parse_args()
    if args.legacy_errors:
        legacy_errors(args.work, args.old)
    elif args.regressions:
        regressions(args.work)
    elif args.latency:
        latency(args.work, args.output)
    else:
        report(args.work, args.old, args.output)
