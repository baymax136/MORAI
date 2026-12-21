"""Independently re-score the first build and compare JSON values.

regression19.speech returns a Python tuple of synthetic panel names.
JSON reloads that tuple as a list. Check the shape and both exact names,
then compare the entire document without modifying it or the first build.
"""
from pathlib import Path
import argparse
import json
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / 'v19'))
import regression19 as regression
from field19 import load, digest
from trialgate19 import guard, parser


def verify(args):
    lock, proof = guard(args)
    scores = regression.speech(args, lock, proof)
    expected = dict(lock=digest(args.lock), method=digest(Path(regression.__file__)),
                    mode='speech', **scores)
    observed = load(args.output)
    assert expected['synthetic'] == regression.TTS
    assert observed['synthetic'] == list(regression.TTS)
    assert expected != observed
    expected['synthetic'] = list(expected['synthetic'])
    if expected != observed:
        raise ValueError('Difference outside the declared tuple conversion')
    print(json.dumps(dict(panels=len(scores['inputs']), sha256=digest(args.output),
                          validated=True)))


if __name__ == '__main__':
    if not __debug__:
        raise RuntimeError('Assertions required')
    p = argparse.ArgumentParser(description=__doc__)
    parser(p)
    verify(p.parse_args())

