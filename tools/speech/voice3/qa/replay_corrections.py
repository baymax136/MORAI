"""Regression replay for the correction cases, independent of the baseline scorer.

Run synthesize.ps1 -Work D:\\Temp\\<case> -Corrections, then run this file with
that directory as its only argument. The work directory is owned by the caller.
For the additional set, run synthesis with -CorrectionVariants and replay
with --variants. Only WAV paths and identifiers are sent to the recognizer.
"""
import argparse
import hashlib
import json
from pathlib import Path
import re
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))


def content(value):
    # The generated numbering, whitespace and sentence boundaries can vary.
    # A digit, word, sign, decimal point or case change must fail the test.
    value = re.sub(r'(?m)^\d{1,2}\. +', '', value)
    return re.sub(r'[\s，,。；;！!]', '', value)


def correct(case, result):
    if case.get('preserveDraft'):
        return (result['mode'] in ('exact', 'direct', 'review') and bool(result['draft'].strip())
                and result['text'] == result['draft'])
    return result['mode'] == 'edited' and content(result['text']) == content(case['expected'])


def evaluate(folder, root, cases):
    from speech import read_pcm
    from voice import Voice
    events = []
    voice = Voice(root, events.append)
    try:
        voice.start()
        if not all(events[-1][k] for k in ('asr', 'vad', 'llm')):
            raise RuntimeError('The local ASR, VAD and text editor must all be loaded')
        for idx, case in enumerate(cases, 1):
            key = case['id']
            if not re.fullmatch('[SPNT][0-9]{2}', key):
                raise ValueError(key)
            path = (folder / 'synthetic' / (key + '.wav')).resolve(strict=True)
            if not path.is_relative_to(folder):
                raise ValueError(path)
            events.clear()
            voice.handle(dict(id=idx, op='wav', path=str(path)))
            if not events or events[-1]['event'] != 'done':
                raise RuntimeError('Incomplete result for ' + key)
            pcm = read_pcm(path)
            yield key, dict(events[-1], hash=hashlib.sha256(pcm).hexdigest())
    finally:
        voice.close()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('work', type=Path)
    parser.add_argument('--root', default=Path('D:/MORAI-Models'), type=Path)
    parser.add_argument('--results', type=Path, help='Check a saved run without loading the models')
    parser.add_argument('--variants', action='store_true', help='Replay the ten additional voice cases')
    args = parser.parse_args()
    work = args.work.resolve(strict=True)
    parent = Path('D:/Temp').resolve(strict=True)
    if not work.is_dir() or work == parent or not work.is_relative_to(parent):
        raise ValueError('Use a dedicated QA directory in D:/Temp')
    dataset = 'correction_variants' if args.variants else 'corrections'
    cases = json.loads((HERE / (dataset + '.json')).read_text('utf8'))
    if args.results:
        results = json.loads(args.results.read_text('utf-8-sig'))
    else:
        with (work / (dataset + '-results.json')).open('x', encoding='utf8') as f:
            results = dict(evaluate(work, args.root.resolve(strict=True), cases))
            json.dump(results, f, ensure_ascii=False, indent=2)
    rejected = []
    for case in cases:
        key = case['id']
        output = results[key]
        if not correct(case, output):
            rejected.append(key)
            print(key, output['mode'], output['text'])
    print(len(cases) - len(rejected), '/', len(cases), 'passed')
    if rejected:
        raise SystemExit('Inspect: ' + ', '.join(rejected))


if __name__ == '__main__':
    main()
