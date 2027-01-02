"""Conservation of ordered identifiers, numbers, negatives, and commands."""
from pathlib import Path
import sys
import guard16
from bundle16 import write
from seventeenth import Editor

if __name__=='__main__':
    root=Path(sys.argv[1])
    guard16.Editor=Editor
    report=guard16.stress(root/'model')
    write(root/'guard.json',report)
    print(report)
    assert report['n']==sum(x['preserved'] for x in report['suites'].values())

