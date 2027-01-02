"""Candidate verification is a separate invocation, never a change to the ASR draft."""
from cadence import inputs


def query(words,marks,start,entry,vocab):
    # The last phrase is the hypothesized word. All inputs here are observable
    # before inference. This channel normally encodes recurring tokens; in this
    # view it identifies the original region, candidate and nearby lexical cues.
    n=len(words)
    end=start+len(entry.source)
    if ''.join(words[start:end])!=entry.source or n+len(entry.target)>112:
        raise ValueError('Invalid candidate alignment')
    marks=list(marks)
    marks[-1]='：'
    suffix=list(entry.target)
    features=inputs(list(words)+suffix,marks+['']*len(suffix),[None]*(n+len(suffix)),vocab)
    phrase=''.join(w if len(w)==1 else '□' for w in words)
    channels=[0]*len(phrase)
    for terms,code in ((entry.cues,4),(entry.blocks,8)):
        for term in terms:
            j=phrase.find(term)
            while j>=0:
                if j+len(term)<=start or j>=end:
                    channels[j:j+len(term)]=[code]*len(term)
                j=phrase.find(term,j+1)
    channels[start:end]=[3]+[2]*(end-start-1)
    features[-1]=channels+[7]*len(suffix)
    return features

def lexical_query(words,marks,start,entry,vocab):
    """Place a copy of the questioned word first. The pointer decision is local.
    The topic indicator describes dictionary coverage, never reference labels.
    The same field can occur in positives and literal / competing contexts.
    """
    end=start+len(entry.source)
    if ''.join(words[start:end])!=entry.source:
        raise ValueError('Candidate not present')
    a,b=''.join(words[:start]),''.join(words[end:])
    supporting=[t for t in entry.cues if t in a or t in b]
    conflicting=[t for t in entry.blocks if t in a or t in b]
    field='冲突' if conflicting else '相关' if supporting else '无关'
    term=max(conflicting or supporting or ['未知'],key=len)
    prefix=list(entry.source+field+term)
    prefix_marks=['']*len(prefix)
    prefix_marks[len(entry.source)-1]='：'
    prefix_marks[-1]='，'
    marks=list(marks)
    marks[-1]='：'
    suffix=list(entry.target)
    tokens=prefix+list(words)+suffix
    if len(tokens)>112:
        raise ValueError('Query too long')
    result=inputs(tokens,prefix_marks+marks+['']*len(suffix),[None]*len(tokens),vocab)
    result[-1]=([3]+[2]*(len(entry.source)-1)+[4]*(len(prefix)-len(entry.source))+
                [0]*len(words)+[7]*len(suffix))
    return result
