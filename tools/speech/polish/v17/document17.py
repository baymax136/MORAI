"""Editor for pasted multi-sentence documents. Never split time-aligned dictation."""
from collections import Counter
import re
from seventeenth import Editor as Turn
from eleventh import guarded, protect, LITERAL_CONTEXT, REPEAT, LITERAL

BOUNDARY=re.compile(r'(?:[。！？；]+[ \t]*|\r?\n+)[ \t]*')
ENTIRE=re.compile('全文|整篇|整段|全部|整份|逐字|所有内容|原文|一字不改|以上内容|前面所有|下列|如下|以下')


class Editor(Turn):
    def analyze(self,text,*,segments=None,pcm=None,reviews=None,terms=None):
        if terms is not None or segments is not None or pcm is not None or reviews is not None:
            return super().analyze(text,segments=segments,pcm=pcm,reviews=reviews,terms=terms)
        if (LITERAL.search(text) or ENTIRE.search(text) or
                not (LITERAL_CONTEXT.search(text) or REPEAT.search(text) or guarded(text) or protect(text))):
            return super().analyze(text)
        # Keep each protected sentence exactly as pasted and submit runs of
        # adjacent unprotected sentences together, preserving half-sentence restarts.
        result=[]
        total=Counter()
        def flush(part):
            if not part.strip():
                result.append(part)
                return
            left=len(part)-len(part.lstrip())
            right=len(part.rstrip())
            out,stats=Turn.analyze(self,part[left:right])
            result.append(part[:left]+out+part[right:])
            total.update(stats)
        start=cursor=0
        for end in [q.end() for q in BOUNDARY.finditer(text)]+[len(text)]:
            piece=text[cursor:end]
            if LITERAL_CONTEXT.search(piece) or REPEAT.search(piece) or guarded(piece) or protect(piece):
                flush(text[start:cursor])
                result.append(piece)
                total['protected']+=1
                start=end
            cursor=end
        flush(text[start:])
        return ''.join(result),dict(total)

