"""Bounded verification views. All symbols already exist in the 1.2 feature schema."""
from cadence import inputs
from codec import split

def prompt(source,target,context,evidence,vocab,gap=None):
    # Identify the input and the candidate explicitly. An output action selects the
    # supplied string; even a novel character can be copied without extending the decoder.
    original=list(source)
    field=list(evidence)
    words,marks=split(context)
    if not words or not source or not target:
        raise ValueError('Empty verification prompt')
    n=len(original)
    prefix=original+field
    punctuation=['']*len(prefix)
    punctuation[n-1]='：'
    punctuation[-1]='，'
    marks[-1]='：'
    sequence=prefix+words+list(target)
    if len(sequence)>112:
        raise ValueError('Long verification prompt')
    gaps=[None]*len(sequence)
    gaps[len(prefix)]=gap
    x=inputs(sequence,punctuation+marks+['']*len(target),gaps,vocab)
    x[-1]=[3]+[2]*(n-1)+[4]*len(field)+[0]*len(words)+[7]*len(target)
    return x

def seam_prompt(a,b,delay,vocab):
    return prompt(a,a,b,'重说',vocab,delay)

def supported(kind,x,y,words):
    # Supply only information observable at inference.
    a=words.get(x,0)
    b=words.get(y,0)
    return kind+('两可' if a and b else '原有' if a else '新词' if b else '未收')
