"""A different part of a turn can be clear even if earlier voices overlap.

This module returns only a time range. It cannot update a transcript, show
a candidate word, or attribute a particular voice. Never enter ordinary
lexical reconciliation for a crowded turn.
"""
import re
from audio18 import clean
from clockgate19 import safe_text
from polarity19 import window,BLOCK


def anchored(x,others):
    """Look for a disputed single negation with continuous flanks."""
    for text in others:
        s=clean(text)
        for m in re.finditer('[不没]',s):
            j=m.start()
            for size in range(1,5):
                if j<size or len(s)-j-1<5-size:continue
                flank=s[j-size:j]+s[j+1:j+6-size]
                if len(flank)==5 and x.count(flank)==1 and s[j-size:j+6-size]not in x:
                    return True
    return False


def separate(interval,region):
    # Include all the playback context, not just the peak frame.
    a,b=interval
    return b+80<=region.start or a>=region.stop+80


def mark(editor,rec,pcm,track,text,heard,region):
    heads=getattr(editor,'clocks',None)
    if (not region or not heads or not hasattr(editor,'_listen') or
            not all(k in heads for k in ('timing','repeatTiming')) or
            not 32*2200<=len(pcm)<=32*21800 or not safe_text(text) or BLOCK.search(text)):
        return
    if len(heard)!=3 or heard[0]!=text or not anchored(clean(text),heard[1:]):return
    if track is None or getattr(track,'simultaneous',None)is None or not hasattr(rec,'models'):return

    def check(tap):
        from once19 import read
        from teacher19 import inspect
        from timing19 import collect
        from timehead19 import predict
        net=tap.scorer
        vocabulary=net.tokenizer
        codes=vocabulary.encode(text)
        if len(codes)>158 or ''.join(map(vocabulary.piece,codes))!=text:return
        frames=read(tap.extract,pcm)
        if not 3<=len(frames)<=308 or len(track.logp)!=len(frames):return
        evidence=inspect(net,[frames],[text])[0]
        scene=collect(track,text,(),evidence,vocabulary,len(pcm)//32)
        if scene is None or scene.x!=clean(text):return
        first=predict(heads['timing'],scene.features)
        second=predict(heads['repeatTiming'],scene.features)
        choice=window(tap,rec,pcm,text,dict(packet=dict(heard=heard)),scene,first,second,track)
        if not choice:return
        area,votes,question=choice
        if question or votes<3 or not separate(area,region):return
        return dict(review=1,detected=1,manual=1,important=1,polarityReview=1,
                    polarityLocal=votes,disjointReview=1,reviewMs=area)
    return editor._listen(rec.models,check)

