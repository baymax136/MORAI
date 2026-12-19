"""Keep spoken restarts and literal speech verbs under an ambiguous insertion.

The same consonant can be aligned to a later repetition across several
passes. Whole-turn consensus alone cannot attribute that sound twice.
This filter can only veto a proposed native ASR insertion.
"""
import re
from audio18 import clean

BREAKS='，,。！？，!?、;；：:\n'
REPORTED=re.compile('说过|意思是|名字|说成|念出|原话|怎么说|请说|别说|照着说|按原文|改口|不对|引号|回答|写成|复述|强调|原样|保留')
REPEAT=re.compile(r'([一-鿿]{1,3})\1')


def ambiguous(text,value):
    x,y=clean(text),clean(value)
    if len(y)!=len(x)+1:return False
    p=next((j for j,(a,b)in enumerate(zip(x,y))if a!=b),len(x))
    if not 0<p<len(x) or y[p+1:]!=x[p:]:return False
    word=y[p]
    # The proposed token also occurs in a hesitation on the left or right.
    for side in (x[max(0,p-5):p],x[p:p+5]):
        if any(word in match[1]for match in REPEAT.finditer(side)):return True
    if word=='是' and x[p-1:p+1]=='就说':
        # In e.g. "他就说" the reading "他就是说" can change reported
        # speech into an explanation. Only a new constituent is eligible.
        starts=[m.start()for m in re.finditer('[一-鿿]',text)]
        if len(starts)!=len(x) or REPORTED.search(text):return True
        start=starts[p-1]
        if start and text[start-1]not in BREAKS:return True
        if re.search('^(你|您|他|她|让|给|这句|那句|不要|可以不|什么|几句|一下|一个|一遍|一声|清楚|明白|怎么|好|没|别|不|[一二三四五六七八九十])',x[p+1:p+5]):return True
    return False
