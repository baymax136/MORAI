"""Deterministic, warm WAV replay across the prior and current recordings."""
from pathlib import Path
import argparse
import sys

HERE=Path(__file__).resolve().parent
sys.path.append(str(HERE))
from seal_release import NAMES,VERSION,checked
import speed19


def run(a):
    if not __debug__:raise RuntimeError('Enable assertions')
    if a.output.exists():raise FileExistsError(a.output)
    book=checked(a.work,a.model)
    assert book['files']==speed19.runtime(a.model)
    a.version=VERSION
    a.size=24
    if a.engine=='text':
        speed19.prose(a)
        return
    prior=speed19.SETS
    assert not set(prior).intersection(NAMES)
    # Stratify by source. Do not filter on latency, quality, caps or model decisions.
    try:
        speed19.SETS=prior+NAMES
        speed19.measure(a)
    finally:
        speed19.SETS=prior


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    for key in ('work','parent','root','sayit','model','output'):
        p.add_argument(key,type=Path)
    p.add_argument('engine',choices=['1.8','4B','1.9','text'])
    run(p.parse_args())
