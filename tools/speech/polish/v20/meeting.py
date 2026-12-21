"""Development meeting blocks. Frozen sampling, no visibility of model outputs."""
from pathlib import Path
from field19 import wenet,SEED
import sys
w=Path(sys.argv[1])
wenet(w,'audioM',['meeting'],set(),[200,300,500],SEED+2)
