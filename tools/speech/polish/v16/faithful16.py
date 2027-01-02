"""Opt-in transcript style. Preserve numbers, restarts and emphatic repetition."""
from difflib import SequenceMatcher
from pathlib import Path
import sys
from engine import FILLER
from stream16 import Editor as Standard
from phonetic13 import clean
from context12 import NUMBER

def decision(src,candidate,stats):
    x,y=clean(src),clean(candidate)
    if x==y:return ''
    if NUMBER.findall(src)!=NUMBER.findall(candidate):return 'keepQuantity'
    if any(stats.get(k) for k in ('omissionRestored','streamRecovered','textRestored',
                                  'voiceRevision','confirmedDuplicate')):return ''
    if len(x)==len(y):
        if (stats.get('fromReading') and not stats.get('semanticEdits') and not stats.get('fromAudio')):
            return 'unconfirmedReading'
        return ''
    if len(x)>3072:return 'preserveLong'
    for tag,i,j,a,b in SequenceMatcher(None,x,y,autojunk=False).get_opcodes():
        if tag=='equal':continue
        if tag!='delete' or not FILLER.fullmatch(x[i:j]) or j-i>3:return 'keepSpoken'
    return ''

class Editor(Standard):
    def analyze(self,text,*,segments=None,pcm=None,reviews=None,terms=None):
        out,stats=super().analyze(text,segments=segments,pcm=pcm,reviews=reviews,terms=terms)
        reason=decision(text,out,stats)
        if reason:
            stats[reason]=1
            return text,stats
        return out,stats

if __name__=='__main__':
    import argparse
    parser=argparse.ArgumentParser()
    parser.add_argument('--model',type=Path,default=Path(__file__).parent)
    parser.add_argument('--backend',choices=['auto','cpu','cuda'],default='auto')
    args=parser.parse_args()
    print(Editor(args.model,backend=args.backend).polish(sys.stdin.buffer.read().decode('utf8').strip()))
