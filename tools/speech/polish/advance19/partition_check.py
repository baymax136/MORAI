"""Compare frozen input and prompt hashes only. Do not score predictions."""
from pathlib import Path
import sys
HERE=Path(__file__).resolve().parent
sys.path.append(str(HERE))
import isolation
from field19 import digest
from trialgate19 import once

def main(w,root):
    if not __debug__:raise RuntimeError('Enable assertions')
    old=isolation.PANELS
    try:
        isolation.PANELS=(*old,'fluency19','brief19')
        report=isolation.check(w,root)
    finally:
        isolation.PANELS=old
    report['comparison']=digest(Path(__file__))
    dest=root/'supplement.json'
    once(dest,report)
    print(digest(dest),flush=True)


if __name__=='__main__':
    main(*map(Path,sys.argv[1:3]))

