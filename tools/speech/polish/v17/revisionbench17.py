"""Blind 48-case confirmation of optional explicit self-correction, plus known probes."""
import argparse
from collections import Counter
import hashlib
from pathlib import Path
import random
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from bench17 import collect_control, digest, fingerprint, letters, load_model, predict, read
from intent17 import cases as previous, checks
from score17 import save


FIXTURE = 'fd60c4e2ee1b69ad453b8b44b08352fb213e22ebb9656a80a266e5350c81ed50'
CONFIRM = 'f37a37e95f3cc35ae283ef96cf516f5355b3717912f6764b9c50ed0c59e26103'
FIRST = '8da1ce5130b410607cea4d7b008d3b5cbdd4a414e7e06c2920c9f3cf827d37fd'
SECOND = '9cfc4358299ba40c0bb0c61136e93da53bf14346c55744a45d25658888b4bc19'


def cases(file, expected=FIXTURE):
    assert hashlib.sha256(file.read_bytes().replace(b'\r\n', b'\n')).hexdigest() == expected
    items = read(file)
    rows = []
    for group, records in items.items():
        assert group in ('revision', 'preserve') and len(records) == 24
        for record in records:
            if group == 'preserve':
                x, patterns = record
                y, obsolete = x, None
            else:
                x, y, patterns, obsolete = record
            assert checks(y, patterns, obsolete) == (True, True), y
            assert checks(x, patterns, obsolete) == (True, group == 'preserve'), x
            rows.append(dict(input=x, expected=y, group=group, patterns=patterns, obsolete=obsolete))
    assert len({r['input'] for r in rows + previous()}) == 108
    random.Random(171220).shuffle(rows)
    return rows


def prompts(rows):
    return {str(i): r['input'] for i, r in enumerate(rows)}


def summarize(rows, outputs):
    totals = {}
    for i, r in enumerate(rows):
        r.update(output={}, facts={}, resolved={})
        for label, texts in outputs.items():
            text = r['output'][label] = texts[str(i)]
            facts, resolved = checks(text, r['patterns'], r['obsolete'])
            r['facts'][label] = facts
            r['resolved'][label] = resolved
            for group in ('all', r['group']):
                totals.setdefault(group, {}).setdefault(label, Counter()).update(
                    n=1, facts=int(facts), resolved=int(resolved), exact=int(letters(text) == letters(r['expected'])),
                    changed=int(letters(text) != letters(r['input'])))
    return totals


def run(args):
    if not __debug__:
        raise RuntimeError('Run without -O to enforce benchmark checks')
    rows, prior = cases(HERE / 'corrections17.json'), previous()
    if args.confirm:
        rows = cases(args.extra, CONFIRM)
        assert not {r['input'] for r in rows} & {r['input'] for r in cases(HERE / 'corrections17.json')}
    inputs, known = prompts(rows), prompts(prior)
    def path(v, confirm=args.confirm):
        suffix = 'confirmation' if confirm else 'revisions'
        return args.work / f'{suffix}-{v}.json'
    if args.version in ('first', 'enhanced'):
        first = args.version == 'first'
        assert not args.confirm, 'Enhanced evaluation consumes both collections automatically'
        args.version = '1.7'
        editor, worker = load_model(args)
        sys.path.insert(0, str(args.root.resolve()))
        if first:
            import revision17_first as revision17
        elif (args.root / 'revision17_second.py').is_file():
            import revision17_second as revision17
        else:
            import revision17
        assert Path(revision17.__file__).resolve().parent == args.root.resolve()
        assert digest(Path(revision17.__file__)) == (FIRST if first else SECOND)
        models = {}
        outputs = {'asr': inputs}
        existing = {'asr': known}
        for version in ('1.6', '1.7', '4B'):
            control = read(path(version))
            old = read(args.work / f'intent-{version}.json')
            assert control['inputs'] == fingerprint(inputs) and old['inputs'] == fingerprint(known)
            for k, value in control['worker'].items():
                if k != 'loadMs':
                    assert old['worker'][k] == value
                    if version == '1.7':
                        assert worker[k] == value
            models[version] = control['worker']
            outputs.update(control['outputs'])
            existing.update(old['outputs'])
        models['revision'] = digest(Path(revision17.__file__))
        tasks = [(outputs, inputs), (existing, known)]
        if not first:
            confirmation = cases(args.extra, CONFIRM)
            check = prompts(confirmation)
            assert not set(check.values()) & (set(inputs.values()) | set(known.values()))
            final = {'asr': check}
            for version in ('1.6', '1.7', '4B'):
                extra = read(path(version, True))
                assert extra['inputs'] == fingerprint(check)
                assert all(extra['worker'][k] == v for k, v in models[version].items() if k != 'loadMs')
                final.update(extra['outputs'])
            tasks.append((final, check))
        for pool, drafts in tasks:
            edits = pool['1.7-revision'] = {}
            for i, text in drafts.items():
                result, trace = revision17.revise(editor, text)
                assert not any(value for k, value in trace.items() if k.lower().endswith('fallback'))
                edits[i] = result
        result = dict(fixture=FIXTURE, worker=models, summary=summarize(rows, outputs), rows=rows,
                      previous=summarize(prior, existing), previousRows=prior)
        if first:
            dest = args.root / 'revisions17-first.json'
            if dest.exists():
                reference = read(dest)
                assert result['summary'] == reference['summary'] and result['previous'] == reference['previous']
                for key in ('rows', 'previousRows'):
                    assert [row['output'] for row in result[key]] == [row['output'] for row in reference[key]]
                print('First revision reproduced')
            else:
                save(dest, result)
        else:
            result.update(confirmationFixture=CONFIRM, confirmation=summarize(confirmation, final),
                          confirmationRows=confirmation)
            print(result['confirmation'])
            save(args.root / 'revisions17.json', result)
        print(result['summary'], result['previous']['revision'])
        return
    if args.version == '4B':
        raw, worker = collect_control(args, inputs)
        outputs = {'4B': {k: v['text'] for k, v in raw.items()}}
    else:
        editor, worker = load_model(args)
        def test():
            return {i: predict(editor, x, 'text', None, None)[0]['text'] for i, x in inputs.items()}
        outputs = {args.version: test()}
        if args.version == '1.7':
            editor.faithful = False
            outputs['1.7-tidy'] = test()
    save(path(args.version), dict(inputs=fingerprint(inputs), worker=worker, outputs=outputs))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('work', type=Path)
    parser.add_argument('version', choices=['1.6', '1.7', '4B', 'first', 'enhanced'])
    parser.add_argument('root', type=Path)
    parser.add_argument('--sayit', type=Path)
    parser.add_argument('--confirm', action='store_true', help='Collect the final 48 unseen prompts')
    parser.add_argument('--extra', type=Path, default=HERE / 'confirmation17.json')
    run(parser.parse_args())
