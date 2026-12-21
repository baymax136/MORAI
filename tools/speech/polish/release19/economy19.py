"""Only skip work that cannot affect a decision.

Memoization is local to one request, decoder mode and exact byte string.
It never crosses a request or changes the arguments sent to native code.
"""
from collections import Counter
import numpy as np
from alignment19 import Alphabet,Track
from support19 import consider
from functools import wraps
from alignment19 import LATIN
import re
from audio18 import clean


class ReadOnce:
    def __init__(self, recognizer):
        self.engine = recognizer
        self.memo = {}
        self.size = 0
        self.saved = 0

    def __getattr__(self, name):
        return getattr(self.engine,name)

    def read(self, mode, audio):
        key = mode,audio
        if type(audio) is bytes and key in self.memo:
            self.saved += 1
            return self.memo[key]
        value = getattr(self.engine,mode)(audio)
        if (type(audio) is bytes and isinstance(value,str) and value
                and len(self.memo)<48 and self.size+len(audio)<=12*1024*1024):
            self.memo[key] = value
            self.size += len(audio)
        return value

    def decode(self, audio):
        return self.read('decode',audio)

    def mandarin(self, audio):
        return self.read('mandarin',audio)


def scoped(callback):
    @wraps(callback)
    def run(editor,text,raw,recognizer,**opts):
        from language19 import Recognizer
        if type(recognizer) is not Recognizer:
            return callback(editor,text,raw,recognizer,**opts)
        temporary = ReadOnce(recognizer)
        try:
            return callback(editor,text,raw,temporary,**opts)
        finally:
            temporary.memo.clear()
            temporary.engine = None
    return run


def sounds(alphabet):
    previous = getattr(alphabet, '_labels19',None)
    if previous is not None:
        return previous
    choices = {}
    for ch, ids in alphabet.mapping.items():
        if ids and re.fullmatch('[一-鿿]',ch):
            for code in ids:
                choices.setdefault(code, set()).add(ids[0])
    result = {key:tuple(sorted(vals)) for key,vals in choices.items()}
    # Only the fixed phone map can outlive this request. No user data.
    alphabet._labels19 = result
    return result


def upper(track, units, slot, peaks):
    # The same phones, allowed skips and floor as Track.likelihood.
    # A polyphone can use any compatible primary label independently on
    # every frame. Both this relaxation and permitting extra skip edges
    # can only increase the score of a candidate in this slot.
    codes = sounds(track.alphabet)
    values = [(p.phone,) for p in units]
    values[slot:slot] = [codes.get(e.phone,(e.phone,)) for e in peaks]
    if len(values)>len(track.logp):
        return -np.inf
    ids = np.zeros(2*len(values)+1,dtype=np.int32)
    ids[1::2] = [v[0] for v in values]
    can = np.zeros(len(ids),dtype=bool)
    can[3::2] = [a!=b or len(a)>1 for a,b in zip(values,values[1:])]
    scores = track.logp[:,ids]
    for pos in range(slot,slot+len(peaks)):
        if len(values[pos])>1:
            scores[:,2*pos+1] = track.logp[:,values[pos]].max(axis=1)
    state = np.full(len(ids),-np.inf)
    state[0] = 0.
    for row in np.maximum(scores,-10.).astype(np.float64):
        update = state.copy()
        update[1:] = np.logaddexp(update[1:],state[:-1])
        jump = np.logaddexp(update[2:],state[:-2])
        update[2:] = np.where(can[2:],jump,update[2:])
        state = update+row
    return np.logaddexp(state[-1],state[-2])


def worthwhile(track,text,reg,scripts):
    if (type(track) is not Track or type(track.alphabet) is not Alphabet
            or re.search(r'\d{96}',text)):
        return True
    width = reg.width-reg.right+reg.left
    if 2<=width<=6 and reg.right-reg.left<=1:
        pattern = r'([一-鿿]{'+str(width)+r'})\1'
        if any(s and s!=text and re.search(pattern,clean(s).casefold()) for s in scripts):
            return True
    before = track.likelihood(text)
    if before is None:
        return False
    units = track.alphabet.split(text)
    for i in range(reg.left,reg.right+1):
        u = reg.start+i-reg.left
        peaks = track.events[u:u+width]
        a = units[i-1].end if i else 0
        b = units[i].start if i<len(units) else units[-1].end
        if not re.fullmatch(r'[\s、，,]*',text[a:b]):
            continue
        if not 1<=len(peaks)<=20 or any(e.phone==LATIN for e in peaks):
            continue
        threshold = .92 if len(peaks)==1 else .67
        if sum(e.probability for e in peaks)/len(peaks)>=threshold:
            if upper(track,units,i,peaks)-before>=1.8*len(peaks)-1e-6:
                return True
    return False


def feasible(track,text,reg,scripts,near,remaining):
    # A further nonmatching crop cannot rescue a word even when every
    # remaining crop would support that same word. Restart alerts receive
    # all their votes whenever the repeated fragment exists in any whole view.
    width = reg.width-reg.right+reg.left
    minimum = 3 if width==1 else 2
    if remaining>=minimum:
        return True
    if 2<=width<=6 and reg.right-reg.left<=1:
        pattern = r'([一-鿿]{'+str(width)+r'})\1'
        if any(s and s!=text and re.search(pattern,clean(s).casefold()) for s in scripts):
            return True
    obs=[('whole',s) for s in scripts if s and s!=text]
    obs += [('tight' if key[1]<=1 else 'wide',s) for key,s in near]
    units = track.alphabet.split(text)
    return any(c.seen+remaining>=minimum for c in consider(text,units,track,reg,obs))


def focus(track,text,raw,regions,scripts,recognizer,window):
    needed = [worthwhile(track,text,reg,scripts) for reg in regions]
    result = []
    omitted = 0
    items = list(window(track,raw,regions))
    pending = Counter(key[0] for key,_ in items)
    for key,wave in items:
        i=key[0]
        if needed[i] and feasible(track,text,regions[i],scripts,
                [(p,s) for p,s in result if p[0]==i],pending[i]):
            result.append((key,recognizer.decode(wave)))
        else:
            needed[i] = False
            omitted += 1
        pending[i] -= 1
    return result,omitted


def can_still_pass(c, answers):
    """A lower bound on contradictions and upper bounds on remaining votes.

    A prefix will only be discarded when all completions fail linking19.vote.
    Unknown windows are assumed perfect on every positive test at once.
    """
    from audio18 import NOISE
    v=[clean(t) if 0<len(t)<142 and not NOISE.search(t) else '' for t in answers]
    def maximum(a,b,fragment):
        return b-a-sum(s.count(fragment)!=1 for s in v[a:b])
    if maximum(0,4,c.left+c.word)<3:
        return False
    right=maximum(4,8,c.word+c.right)
    patch=c.left+c.word+c.right
    old=c.left+c.old+c.right
    middle=maximum(8,12,patch)
    hits=maximum(12,20,patch)
    conflict=sum(old in z for z in v[8:])
    if middle<2 or hits<4 or conflict>1:
        return False
    if c.replacement:
        if c.votes==1 and (right<3 or middle<3 or hits<6 or conflict):
            return False
        # Even a special contrast needs one relative onset and seven joins.
        if not right or (right==1 and (middle+hits<7 or conflict)):
            return False
    elif right<3 or middle+hits<8:
        return False
    return True


def verify_link(editor,rec,pcm,text,c,start,end,pre,near,trace,vote):
    """Use acoustic controls only after unprompted excerpts support both anchors."""
    answers=[]
    clips=(*pre,*near)
    if len(clips)!=20:
        raise ValueError('Invalid reread plan')

    for clip in clips:
        answers.append(rec.decode(clip))
        trace['windows']=trace.get('windows',0)+1
        if not can_still_pass(c,answers):
            return
    result=vote(c,answers[:12],answers[12:])
    if result:
        scores=editor.attribution(rec.models,pcm,text,c.out,start,end,phases=True)
        return result,scores
