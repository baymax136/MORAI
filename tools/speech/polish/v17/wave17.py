"""Offline audio import for the local Windows preview. No persistence or microphone."""
import json
import os
from pathlib import Path
import subprocess
import sys
import numpy as np


def read_pcm(file):
    import soundfile as sf
    if Path(file).suffix.lower()!='.wav' or not Path(file).is_file():
        raise ValueError('Expected WAV')
    with sf.SoundFile(file) as audio:
        rate=audio.samplerate
        if (audio.format not in ('WAV','WAVEX','RF64') or audio.channels not in (1,2)
                or not 8000<=rate<=96000 or not .3<=audio.frames/rate<=300):
            raise ValueError('Unsupported audio')
        chunks=[]
        for part in audio.blocks(blocksize=rate,dtype='float32',always_2d=True):
            mono=part.mean(1)
            if not np.isfinite(mono).all():
                raise ValueError('Invalid waveform')
            if rate!=16000:
                # Area averaging reduces aliasing when downsampling.
                points=np.linspace(0,len(mono),round(len(mono)*16000/rate)+1)
                if rate>16000:
                    summed=np.r_[0,np.cumsum(mono,dtype=np.float64)]
                    mono=np.diff(np.interp(points,np.arange(len(summed)),summed))*16000/rate
                else:
                    mono=np.interp(points[:-1],np.arange(len(mono)),mono)
            chunks.append(np.rint(mono*32768).clip(-32768,32767).astype('<i2').tobytes())
        return b''.join(chunks)


def transcribe(editor,file,faithful,config,progress=None):
    pcm=read_pcm(file)
    location=Path(config['worker'])
    flags=subprocess.CREATE_NO_WINDOW if os.name=='nt' else 0
    draft,finished=[],[]
    trace={'generated':0}
    # Only pass raw samples to the decoder. File paths and annotations do not
    # enter the ASR process. Limit one worker to the lifetime of this request.
    with subprocess.Popen([config['node'],str(location)],stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,
                          creationflags=flags) as child:
        try:
            child.stdin.write(pcm)
            child.stdin.close()
            cursor=0
            for i,line in enumerate(child.stdout):
                row=json.loads(line)
                a,b=row['a'],row['b']
                if row['i']!=i or a!=cursor or not a<b<=len(pcm)//2:
                    raise ValueError('Incomplete segment')
                cursor=b
                if progress:
                    progress(i+1,row['count'])
                text=row['text']
                if not text:
                    continue
                raw=pcm[a*2:b*2]
                parts=[dict(start=0,end=len(raw)/32,text=text)]
                out,stats=editor.analyze(text,segments=parts,pcm=raw,reviews=row['views'],faithful=faithful)
                draft.append(text)
                finished.append(out)
                for key,v in stats.items():
                    if isinstance(v,int):
                        trace[key]=trace.get(key,0)+v
            if child.wait(timeout=10) or cursor*2!=len(pcm) or not draft:
                raise ValueError('ASR failed or silence')
        finally:
            if child.poll() is None:
                child.kill()
    return '\n'.join(draft),'\n'.join(finished),trace

