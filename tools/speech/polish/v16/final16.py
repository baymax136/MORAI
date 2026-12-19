"""Final independent evaluation, selected after freezing the optional style."""
from pathlib import Path
from reserve16 import generate
import sys
if __name__=='__main__':generate(Path(sys.argv[1]),final=True)
