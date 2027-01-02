"""Retest the same 192 authored drafts serially after the parallel benchmark."""
import argparse
from pathlib import Path
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from bench17 import (VERSIONS, load, collect_control, load_model, predict, result_file,
                     fingerprint, read)
from score17 import save, timing


def run(args):
    name = 'challenge17'
    data, _, _ = load(args.work, name, 'text')
    prompts = {str(i): x for i, x in enumerate(data['text'])}
    def path(v):
        return args.work / f'latency-{v}.json'

    if args.version == 'report':
        results = {label: read(path(label)) for label in VERSIONS}
        assert all(row['inputs'] == fingerprint(data) for row in results.values())
        save(args.root / 'latency17.json', results)
        print(results)
        return
    previous = read(result_file(args.work, args.version, name, 'text'))
    assert previous['drafts'] == fingerprint(data)
    if args.version == '4B':
        observed, worker = collect_control(args, prompts)
    else:
        model, worker = load_model(args)
        observed = {i: predict(model, x, 'text', None, None)[0] for i, x in prompts.items()}
    assert all(worker[k] == value for k, value in previous['worker'].items() if k != 'loadMs')
    first = previous['results']['text']
    differences = sum(value['text'] != first[int(i)]['text'] for i, value in observed.items())
    report = dict(inputs=fingerprint(data), worker=worker, changedOutputs=differences,
                  **timing(value['ms'] for value in observed.values()))
    save(path(args.version), report)
    print(args.version, report)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('work', type=Path)
    parser.add_argument('version', choices=[*VERSIONS, 'report'])
    parser.add_argument('root', type=Path)
    parser.add_argument('--sayit', type=Path)
    run(parser.parse_args())
