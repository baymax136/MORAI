"""Optional recovery only for a confirmed dropout with the complete original PCM.

The default 1.7 editor remains the fallback. This policy can additionally borrow
a common *substring* from two local reviews even when the rest of them differs.
"""
from collections import Counter
from difflib import SequenceMatcher
import re
import unicodedata

from audio17 import (CONDITION, GLYPH, MODAL, NOISE, PERSONAL, RISK, TITLE,
                     eligible, voiced)
from phonetic13 import clean, evidence, forbidden, HAN
from recovery16 import permitted
from semantic15 import LITERAL
from cadence import align

CAUTION=re.compile('取消|同意|收回|反悔|命令|必须|禁止|只许|允许|不得|拒绝|发给|提交|打开|'
                   '关闭|转给|先别|同事|朋友叫|地址|姓名|签字|修改|撤回|先生|总监|'
                   '不对|说错|口误|通知|确认|支付|先生|直接|请|不要|仅|她|他|它|您|咱')
PUNCT=re.compile(r'[\s，、,]*')


def consensus_draft(text, part, pcm, reviews):
    """Return an alternative for manual review. No automatic critical edits.

    This is the exact single draft used by all three systems in loss-shared.
    It can disagree on names, numbers or commands. Never treat agreement
    between two decodes as verification of the speaker or their intent.
    """
    def normalized(s):
        return re.sub(r'[\W_]+','',unicodedata.normalize('NFKC',s).casefold())
    if (not isinstance(part,dict) or part.get('truncated') is not True
            or part.get('loss') not in ('internal','tail') or part.get('text')!=text
            or not isinstance(pcm,(bytes,bytearray))):
        return text
    try:
        align(text,[part],pcm)
        pair=evidence([part],pcm,reviews,Counter()).get(0)
        if pair and normalized(pair[0]) and normalized(pair[0])==normalized(pair[1]):
            return pair[0]
    except (ValueError,TypeError,KeyError,IndexError,BufferError,AttributeError,OverflowError):
        pass
    return text


def proposals(x,view,loss):
    y=clean(view)
    if not y or len(y)>96 or forbidden(view) or LITERAL.search(view):
        return set()
    offsets=[m.start() for m in GLYPH.finditer(view)]
    matcher=SequenceMatcher(None,x,y,autojunk=False)
    if matcher.ratio()<.5:
        return set()
    # Pair matching islands rather than isolated edits. If an ASR hallucinated
    # a syllable in the gap, a matching interior character can be incidental.
    blocks=[b for b in matcher.get_matching_blocks() if b.size>=2]
    candidates=set()
    for pos,(a,b,size) in enumerate(blocks):
        i,u=a+size,b+size
        if loss=='tail':
            ends=[(len(x),len(y),0)] if size>=3 else []
        else:
            ends=blocks[pos+1:pos+3]
        for j,v,right in ends:
            if not (0<=j-i<=4 and 1<=v-u-(j-i)<=12 and v-u<=14):
                continue
            word=y[u:v]
            if not HAN.fullmatch(word) or x.count(x[i-min(3,size):j+min(right,3)])!=1:
                continue
            context=view[offsets[u-1]:offsets[v-1+int(right>0)]+1]
            if not HAN.fullmatch(PUNCT.sub('',context)):
                continue
            if x[:i].endswith(word) or x[j:].startswith(word):
                continue
            new=x[:i]+word+x[j:]
            if (not permitted(x,new) or not word.strip('嗯啊呃哦呀嘛哈呢')
                    or any(rx.findall(x)!=rx.findall(new) for rx in
                           (MODAL,CONDITION,CAUTION,NOISE,TITLE,PERSONAL,RISK))):
                continue
            candidates.add((i,j,word))
    return candidates


def recover(text, fallback, part, pcm, reviews, terms=()):
    """Overlay at most one agreed block on an otherwise intact marked segment."""
    if (terms or not isinstance(part,dict) or part.get('truncated') is not True
            or part.get('loss') not in ('internal','tail') or part.get('text')!=text
            or not isinstance(pcm,(bytes,bytearray)) or not eligible(text)
            or clean(text)!=clean(fallback)):
        return fallback
    try:
        align(text,[part],pcm)
        pair=evidence([part],pcm,reviews,Counter()).get(0)
        if not pair:
            return fallback
        x=clean(text)
        both=proposals(x,pair[0],part['loss']) & proposals(x,pair[1],part['loss'])
        if not both:
            return fallback
        # Equivalent alignments producing the same string are one candidate.
        unique={x[:i]+s+x[j:]:(i,j,s) for i,j,s in both}
        if len(unique)!=1:
            return fallback
        y,(i,j,s)=next(iter(unique.items()))
        if not voiced(pcm,part,len(y)):
            return fallback
        pos=[m.start() for m in GLYPH.finditer(text)]
        left=pos[i-1]+1
        right=pos[j] if j<len(x) else pos[-1]+1
        replaced=PUNCT.sub('',text[left:right])
        if replaced and not HAN.fullmatch(replaced):
            return fallback
        out=text[:left]+s+text[right:]
        if permitted(text,out) and clean(out)==y:
            return out
    except (ValueError,TypeError,IndexError,KeyError,BufferError,AttributeError,OverflowError):
        pass
    return fallback


def analyze(editor,text,part,pcm,reviews,terms=()):
    out,stats=editor.analyze(text,segments=[part],pcm=pcm,reviews=reviews,terms=terms,faithful=True)
    if any(stats.get(k) for k in ('protected','literal','veto','badTiming','semanticFallback','streamFallback')):
        return out,stats
    final=recover(text,out,part,pcm,reviews,terms)
    if final!=out:
        stats['recaptured']=len(clean(final))-len(clean(text))
    return final,stats

