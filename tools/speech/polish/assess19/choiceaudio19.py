"""Bind a possible missing word to the actual local draft for manual review.

This never changes a transcript. No coordinates from another request or a
draft provided by the caller are accepted. Word offsets here are mapped to
UTF-16 only after verifying both literal neighbours.
"""
import re
from audio18 import clean, GLYPH, LITERAL

BLOCK = ('accepted','incompleteCheck','mismatch','staleAudio','overlap','presence',
         'pairedReview','hiddenSpeech','keepTerm','keepHistory','spellingReview',
         'separatedViews','isolateMs','speakerConflict','crowded','crossTalk')
CLOSED = re.compile('我们|咱们|你们|他们|然后|还有|因为|之前|所以|本来|当时|现在')


def offer(text,result,trace):
    if (not isinstance(text,str) or text!=result or not 8<=len(text)<=115
            or not trace.get('manual') or any(trace.get(k) for k in BLOCK) or not trace.get('reviewMs')
            or LITERAL.search(text) or not re.fullmatch('[一-鿿，,。！？?!、 ]+',text)):
        return
    if not trace.get('weakWord') or trace.get('acousticVotes',0)<5 or trace.get('isolatedVotes',0)<3 or trace.get('joinedVotes',0)<4:
        return
    index=trace.get('position')
    word=trace.get('listenFor')
    if type(index) is not int or not isinstance(word,str) or not CLOSED.fullmatch(word):
        return
    units=list(GLYPH.finditer(text))
    if not 2<=index<=len(units)-2:
        return
    l,r=units[index-1],units[index]
    if text[l.end():r.start()] not in ('','，',','):
        return
    if word in clean(text)[index-2:index+2] or word in text[max(0,r.start()-6):r.start()+6]:
        return
    at=r.start()
    a,b=units[index-2].start(),units[index+1].end()
    snippet=text[a:b]
    if len(snippet)>9 or not re.fullmatch('[一-鿿，,]+',snippet) or text.find(snippet)!=text.rfind(snippet):
        return
    return dict(sourceCue=snippet,cueOffset=at-a,word=word)


def point(mark,trace,terms,x,y):
    if terms or mark['kind'] in ('overlap','presence','compare','restored','verified'):
        return mark
    hint=offer(x,y,trace)
    if hint and mark.get('listenFor')==hint['word']:
        mark.update(sourceCue=hint['sourceCue'],cueOffset=hint['cueOffset'])
    return mark

