"""Boundary before a token, in ms. Zero and unknown have different values."""
import math
from collections import defaultdict
import numpy as np
from codec import split, features


def bucket(ms):
    if ms is None:
        return 0
    return 1 + sum(ms >= t for t in (80,180,360,720,1500))


def hints(words):
    # Recurrence is a feature only. Two similar beginnings are not proof of an edit.
    out = [0]*len(words)
    seen = defaultdict(list)
    for j,w in enumerate(words):
        for i in reversed(seen[w]):
            if j-i > 26:
                break
            n = 1
            while n<min(8,j-i,len(words)-j) and words[i+n]==words[j+n]:
                n += 1
            if n >= 2 or j-i <= 2:
                out[j] = max(out[j],4+min(n,4))
                out[i] = max(out[i],min(n,4))
        seen[w].append(j)
    return out


def inputs(words, marks, gaps, vocab):
    return [*features(words,marks,vocab),list(map(bucket,gaps)),hints(words)]


def measure(signal, words, marks):
    """Map interior low-energy intervals to nearby punctuation or token edges.
    The mapping is approximate and must not authorize a deletion on its own.
    """
    gaps = [None]*len(words)
    samples = np.asarray(signal,dtype=np.float32).reshape(-1)
    n = len(samples)//160
    if n < 26 or len(words)<2:
        return gaps
    energy = np.sqrt(np.mean(samples[:n*160].reshape(n,160)**2,axis=1))
    hi = np.percentile(energy,88)
    if not np.isfinite(hi) or hi<=0:
        return gaps
    cut = min(.24*hi,max(.04*hi,1.8*np.percentile(energy,10)))
    active = np.flatnonzero(energy>cut)
    if len(active)<12:
        return gaps
    weights = np.array([max(1,min(len(w)*.52,5)) for w in words],dtype=float)
    edges = weights.cumsum()[:-1]/weights.sum()
    for i in np.flatnonzero(np.diff(active)>=13):
        at = (i+1)/len(active)
        dist = np.abs(edges-at)
        if dist.min()>.23:
            continue
        costs = dist + np.array([0 if m else min(.08,1.6/len(words)) for m in marks[:-1]])
        k = int(costs.argmin()) + 1
        gaps[k] = max(gaps[k] or 0,int(active[i+1]-active[i]-1)*10)
    return gaps


def align(text, segments=None, pcm=None):
    """Segments or words [{text,start,end}] in ms on a shared mono 16 kHz clock.
    Require the same lexical stream. Never invent a time for an unmatched token.
    """
    words,marks = split(text)
    timing = [None]*len(words)
    counts = dict(boundaries=0,estimated=0)
    if not segments:
        return timing,counts
    signal = np.frombuffer(pcm,dtype='<i2') if pcm is not None else None
    seen = []
    last = -1
    for item in segments:
        start,end = item['start'],item['end']
        if not (isinstance(start,(int,float)) and isinstance(end,(int,float)) and
                math.isfinite(start) and math.isfinite(end) and 0<=start<end and
                start>=last-320 and end>last and (signal is None or end*16<=len(signal))):
            raise ValueError('Invalid timestamp')
        part,punct = split(item['text'])
        pos = len(seen)
        if part != words[pos:pos+len(part)]:
            raise ValueError('Timing and transcript differ')
        if part and signal is not None:
            spans = measure(signal[round(start*16):round(end*16)],part,punct)
            timing[pos:pos+len(part)] = spans
            counts['estimated'] += sum(t is not None for t in spans)
        if last>=0 and part and pos>0:
            timing[pos] = max(0,round(start-last))
            counts['boundaries'] += 1
        last = end
        seen.extend(part)
    if seen!=words:
        raise ValueError('Incomplete timeline')
    return timing,counts
