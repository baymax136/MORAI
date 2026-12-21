"""Run the shipped optional readable mode on the verified transcripts."""
import argparse
import sys
from pathlib import Path

sys.path.append(str(Path(__file__).resolve().parent))
from gate import checked, D, VERSION, NAMES
from bench19 import start, runtime
from field19 import digest, load
from score19 import paired_data
from styles19 import fresh
from trialgate19 import once


def run(a):
    import torch
    book = checked(a.work, a.sealed)
    primary = load(a.work / 'shipLock19.json')
    info = book if a.version == VERSION else primary
    assert runtime(a.model) == info['files']
    torch.cuda.set_per_process_memory_fraction(.155)
    editor, _ = start(a.model)
    assert editor.config['checkpoint'] == book['model']
    for name in a.names:
        rows, facts = paired_data(a.work, a.version, name)
        if name in NAMES:
            for k in ('inputs', 'observations', 'audio', 'labels', 'n'):
                assert facts[k] == book['audio'][name][k]
        assert facts['script'] == primary['evaluators']['bench19.py']
        assert facts['files'] == info['files'] and facts['model'] == book['model']
        packet, tags = fresh(editor, a, rows, facts)
        target = a.work / 'oral' / (a.version + '-readable') / (name+'.json')
        once(target, packet)
        print(a.version, name, len(rows), digest(target), flush=True)
    assert runtime(a.model) == info['files']


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ('work', 'sealed', 'model'):
        parser.add_argument(key, type=Path)
    parser.add_argument('version', choices=[VERSION, D['base']])
    parser.add_argument('names', nargs='+', choices=[*NAMES, 'finaloral19'])
    run(parser.parse_args())
