"""Generate the reader's small runtime adapter in a fresh staged directory only."""
from pathlib import Path
import shutil

SRC=Path(__file__).resolve().parent


def install(home,edit,policies):
    model=home/'model'
    for name in ('sonicpack19','phoneread19'):
        shutil.copyfile(SRC/(name+'.py'),model/(name+'.py'))
    edit(model/'engine.py',[(
"""        self.generate=graph('generate.onnx')""",
"""        from sonicpack19 import graph as restored
        self.generate=ort.InferenceSession(restored(root,config),opts,providers=['CPUExecutionProvider'])""")])
    edit(home/'polish19.py',[(
"""        self._check_lock=threading.RLock()""",
"""        import sonicpack19
        sonicpack19.bind(self)
        self._check_lock=threading.RLock()""")])
    if policies:
        shutil.copyfile(SRC/'boundarylex19.py',model/'boundarylex19.py')
        edit(home/'audio19.py',[(
"""            proof=continuity19.verify(editor,recognizer,pcm,listener,text,packet['heard'],trace)
        if proof:""",
"""            proof=continuity19.verify(editor,recognizer,pcm,listener,text,packet['heard'],trace)
        if not proof:
            import boundarylex19
            proof=boundarylex19.examine(editor,recognizer,pcm,listener,text,packet['heard'],trace)
        if proof:""")])


