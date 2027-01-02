"""MORAI-Polish 1.9. Local original audio, draft-independent detection, guarded edits."""
from pathlib import Path
from collections import Counter
import re,sys,unicodedata
from difflib import SequenceMatcher

HERE=Path(__file__).resolve().parent
if (HERE/'model').is_dir():
    sys.path[:0]=[str(HERE),str(HERE/'model')]
from audio18 import (checked,signature,activity,read_pcm,ranges,views,review,patch,clean,
                     CRITICAL,NOISE)
from alignment19 import Alphabet,Track,LATIN
from weights19 import TAPS,READER
from language19 import Recognizer
from listen19 import candidates,focused
from support19 import decision,SENSITIVE,REPEATED,FILL
from bridge19 import infer,span,finish
import edges19
import switchback19
import attribution19
import phase19
import seams19
import alerts19
import agreement19
import tempo19
import qualifier19
import stitch19
import rejoin19
import presence19
import rapid19
import crowd19
import focus19
import auxiliary19
import quorum19
import coalesce19
import echoes19
import spot19
import wings19
import trailing19
import onset19
import residual19


class Listener:
    def __init__(self,editor,models):
        import torch
        from encoder19 import Acoustic
        from ctc19 import Reader
        self.models=Path(models).resolve(strict=True)
        self.alphabet=Alphabet(editor.index)
        self.extract=Acoustic(self.models,levels=TAPS)
        from jointvoice19 import Joint
        self.voicing=Joint(editor.voicing,self.extract) if getattr(editor,'voicing',None) else None
        self.net=Reader(**READER)
        self.net.load_state_dict({k:torch.from_numpy(a) for k,a in editor.heads.acoustic.items()},strict=True)
        self.net=self.net.to(self.extract.device).eval()
        self.speakers=None
        extra=editor.heads.concurrency
        if extra is not None:
            from speaker19 import Concurrency
            from weights19 import SPEAKER
            self.speakers=Concurrency(**SPEAKER)
            self.speakers.load_state_dict({k:torch.from_numpy(v) for k,v in extra.items()},strict=True)
            self.speakers=self.speakers.to(self.extract.device).eval()

    def batch(self,clips):
        import torch
        with torch.inference_mode():
            if self.voicing:
                parts,peaks=self.voicing.batch(clips)
            else:
                parts=self.extract.batch(clips)
            packed=torch.nn.utils.rnn.pad_sequence(parts,batch_first=True)
            result=self.net(packed).log_softmax(-1).cpu().numpy()
            tracks=[Track(self.alphabet,result[i,:len(z)]) for i,z in enumerate(parts)]
            if self.voicing:
                for track,values in zip(tracks,peaks,strict=True):
                    track.voicing=values
            if self.speakers is not None:
                steps=torch.arange(packed.shape[1],device=packed.device)
                lengths=torch.tensor([len(z)for z in parts],device=packed.device)
                mask=steps[None,:]<lengths[:,None]
                side=self.speakers(packed,mask).sigmoid().cpu().numpy()
                for i,z in enumerate(parts):
                    tracks[i].simultaneous=side[i,:len(z)]
            return tracks

    def __call__(self,pcm):
        import torch
        with torch.inference_mode():
            if self.voicing:
                (features,),(peaks,)=self.voicing.batch([pcm])
            else:
                features=self.extract(pcm)
            scores=self.net(features[None]).log_softmax(-1)
            result=Track(self.alphabet,scores[0].cpu().numpy())
            if self.voicing:
                result.voicing=peaks
            if self.speakers is not None:
                result.simultaneous=self.speakers(features[None]).sigmoid()[0].cpu().numpy()
            return result


def confirm_editor(track,text,value,stats,editor=None):
    """An original recording can veto a plausible but unspoken text expansion."""
    x,y=clean(text),clean(value)
    if x==y:
        return value,stats
    if len(y)<len(x):
        # A voiced backchannel can carry assent. It may be omitted from a separate
        # cleanup preview but the time-aligned faithful transcript retains it.
        if re.sub('[嗯呃]','',x)==re.sub('[嗯呃]','',y):
            # Lack of a confident CTC match is not evidence of a hallucination.
            return text,dict(keepInterjection=1)
        return text,dict(keepSpeech=1)
    if len(y)==len(x):
        if (CRITICAL.findall(x)!=CRITICAL.findall(y) or
                any(a!=b and a in '他她它祂' for a,b in zip(x,y))):
            return text,dict(keepFact=1)
        if track.alphabet.phones(text)==track.alphabet.phones(value):
            if editor is None or not editor.heard_spelling(text,value):
                return text,dict(keepHomophone=1)
            return value,dict(stats,spellingCandidate=1)
    lo,hi=track.likelihood(text),track.likelihood(value)
    if lo is None or hi is None or hi-lo<max(3.,2.5*(len(y)-len(x))):
        return text,dict(keepAudio=1)
    if len(y)>len(x):
        i,j,word=span(x,y)
        phones=track.alphabet.phones(word)
        if (i!=j or not word or LATIN in phones or -1 in phones or
                CRITICAL.findall(x)!=CRITICAL.findall(y) or SENSITIVE.search(y)):
            return text,dict(keepAudio=1)
        units,_,pairs=track.hypotheses(value)
        mapping=dict(pairs)
        a=next((k for k,u in enumerate(units) if len(clean(value[:u.start]))==i),None)
        if a is None or a not in mapping:
            return text,dict(keepAudio=1)
        k=mapping[a]
        if (k+len(phones)>len(track.events) or not all(mapping.get(a+j)==k+j for j in range(len(phones)))
                or min(z.probability for z in track.events[k:k+len(phones)])<.53):
            return text,dict(keepAudio=1)
    return value,dict(stats,acousticText=1)


def corroborated(text,value,heard):
    """Two independent decoding passes must prefer the complete new local spelling."""
    x,y=clean(text).casefold(),clean(value).casefold()
    if len(x)!=len(y) or x==y or len(heard)!=2:
        return False
    for i,(old,new) in enumerate(zip(x,y)):
        if old==new:
            continue
        lo,hi=max(i-2,0),i+3
        src,target=x[lo:hi],y[lo:hi]
        if len(target)<3 or x.count(src)>1 or re.search(r'[零〇两一二三四五六七八九十百千万\d]',target):
            return False
        for s in heard:
            sequence=clean(s).casefold()
            if sequence.count(target)!=1 or src in sequence:
                return False
    return True


def hint(info):
    """A closed list of short grammatical cues for a listen-back question.

    Never offer open vocabulary, a guessed number or a whole alternative
    transcript. A cue cannot be used to modify the draft.
    """
    cue=info.get('listenFor')
    if (info.get('manual') and not info.get('accepted') and isinstance(cue,str)
            and 1<=len(cue)<=4 and (alerts19.IMPORTANT.fullmatch(cue) or
                        alerts19.MODAL.fullmatch(cue) or alerts19.PREFIX.fullmatch(cue) or
                        qualifier19.POLAR.fullmatch(cue))):
        return cue
    return ''


def details(info,n):
    """Review metadata is request-local. Expose time, not an unchecked substitution."""
    out={k:v for k,v in info.items() if k not in ('suggestion','listenFor')}
    if hint(info):
        out['listenFor']=hint(info)
    if 'reviewMs' in out:
        lo,hi=out['reviewMs']
        out['reviewMs']=[max(0,lo),min(round(n/32),hi)]
    return out


def isolated(track,text,edge,signals):
    """A second voice at the edge can be real speech yet belong to another turn."""
    if not all(k in signals for k in ('solo','isolated','neighbor')):
        return
    a,b,c=(clean(signals[k]) for k in ('solo','isolated','neighbor'))
    x=clean(text)
    if not a or a!=b or not 2<=len(a)<=30 or a in x or FILL.fullmatch(a) or REPEATED.search(a):
        return
    first=edge.side=='prefix'
    # A weak or different speaker is review-only unless also confirmed in decision().
    support=(c.startswith(a) if first else c.endswith(a))
    if support or len(a)>=4 and edge.strength>=.62:
        return dict(manual=1,isolatedSpeech=1,agreement=2+int(support),
                    reviewMs=[edge.start//16,edge.stop//16])


def valid(text):
    from polish19 import LITERAL
    return bool(isinstance(text,str) and text.strip() and len(text)<=270 and
                not LITERAL.search(text) and not switchback19.literal(text) and not NOISE.search(text))


def validate_packet(packet,raw):
    return (isinstance(packet,dict) and packet.get('id')==signature(raw)
            and type(packet.get('heard')) in (tuple,list) and len(packet['heard'])==3
            and all(type(s)==str for s in packet['heard']))


def history_veto(text,value,context):
    """External or earlier turns cannot propose changes to the waveform.

    Keep literal requests, attributions and explicitly competing spellings
    intact. An unrelated earlier segment should not disable local checks.
    """
    if not context:
        return False
    from polish19 import LITERAL,competing,SCOPE_BREAK
    from refer19 import SPEAKER
    prior=context[-384:]
    if any(marker.search(prior)for marker in (LITERAL,SPEAKER,SCOPE_BREAK)):
        return True
    if text==value:
        return False
    return competing(text,value,prior)


def request(editor,text,raw,recognizer,*,context='',terms=(),loss=None,full=False,initial=None,
            draft=None,listener=None,packet=None):
    """Core for paired replay and live recognition. No reference text, position or duration hints."""
    # A protected glossary is a veto, never a hint for a native decoder.
    # Unrelated terms must not disable gap detection or move the segment
    # selected for playback. Attached external drafts retain their stricter
    # matching policy. Keep unverified strings out of protected requests.
    if terms and initial is not None and loss is None:
        value,info=request(editor,text,raw,recognizer,context=context,terms=(),full=full,
                           initial=initial,draft=draft,listener=listener,packet=packet)
        if term_change(text,value,terms):
            return text,dict(keepTerm=1)
        return value,{k:v for k,v in info.items()if k not in ('suggestion','listenFor','excerpt')}
    observations={} if initial is not None and loss is None and getattr(editor,'voicing',None) else None
    result=_first(editor,text,raw,recognizer,context=context,terms=terms,loss=loss,full=full,
                  initial=initial,draft=draft,listener=listener,packet=packet,observations=observations)
    if not observations:
        return result
    import weakword19
    value,info=weakword19.recheck(editor,recognizer,observations['pcm'],text,observations,result)
    if value==text and not info.get('accepted') and not history_veto(text,text,context):
        before=(value,info)
        import rhotic19
        value,info=rhotic19.recheck(editor,recognizer,observations['pcm'],text,observations,(value,info))
        if value==text and not info.get('accepted'):
            import unfold19
            value,info=unfold19.recheck(editor,recognizer,observations['pcm'],text,observations,(value,info))
        if value!=text and history_veto(text,value,context):
            value,info=before
    return value,details(info,len(observations['pcm']))


def _first(editor,text,raw,recognizer,*,context,terms,loss,full,initial,draft,listener,packet,observations):
    if loss not in (None,'internal','tail'):
        raise ValueError('Unknown interruption flag')
    if not isinstance(text,str) or not isinstance(context,str):
        raise TypeError('Expected text and context strings')
    raw=checked(raw)
    if packet is not None and not validate_packet(packet,raw):
        return text,dict(staleAudio=1)
    if activity(raw)<10:
        return text,dict(silent=1)
    if not valid(text):
        return text,dict(protected=1)
    if initial is not None and initial!=text:
        raise ValueError('Mismatched ASR draft')
    track=listener(raw) if listener is not None else editor.acoustic(recognizer.models,raw)
    if draft is None:
        draft=editor.analyze(text,context=context,terms=terms)
    fallback=confirm_editor(track,text,*draft,editor=editor)
    # Acoustic alignment alone cannot decide a homophone. In ordinary
    # dictation require two rereads of the local phrase plus semantic support.
    if fallback[1].get('spellingCandidate'):
        if initial is not None and packet is None:
            packet=review(recognizer,raw,initial=initial)
        if initial is None or not corroborated(text,fallback[0],packet['heard'][1:]):
            fallback=text,dict(keepHomophone=1,spellingReview=1)
        else:
            fallback=fallback[0],dict(fallback[1],spellingVerified=1)
    x=clean(text)
    if not x or not track.events:
        return fallback
    # Find the locations before requesting another ASR view.
    regions=candidates(track,text)
    mixed=switchback19.trigger(track,text)
    edges=edges19.find(track,text,raw)
    multi=[z for z in regions if z.width-z.right+z.left>=2]
    if not full and not loss and initial is not None:
        # Skip costly one-phone reviews of a native first draft.
        regions=multi
    # Attribution is for primary recognition only. External drafts are checked
    # by their independently supplied full-audio decode in the bridge above.
    primary=initial is not None and not loss
    prefix=primary and attribution19.leading(track,text)
    slots=attribution19.locations(track,text,raw,full) if primary else []
    fragments=seams19.regions(track,text,raw,full) if primary else []
    shifted=[]
    fading=None
    caution=primary and alerts19.trigger(track,text,len(raw)//32)
    alternates=[]
    eligible=primary and phase19.eligible(track,text,raw,full)
    crowded=crowd19.window(track,len(raw)//32) if primary else None
    temporal=editor.missing(track,text) if primary and hasattr(editor,'missing') else None
    lost=focus19.missing_turn(getattr(track,'simultaneous',None),temporal,len(raw)//32,full)
    concern=(residual19.peak(track,temporal,text,len(raw)//32,full=full)
             if primary and clean(fallback[0])==x else None)
    if caution or eligible or crowded or lost or concern:
        if eligible:
            fading=phase19.fading(track,text,raw)
        clips=list(phase19.audio_views(raw))
        if len(clips)==len(phase19.PHASES):
            others=editor.shifted(recognizer.models,clips)
            alternates=[track,*others]
            if eligible:
                shifted=phase19.groups(alternates,text,raw,full=full)
    latent=attribution19.compressed_anchors(alternates,text,raw) if alternates and not slots else {}
    if latent:
        slots=[v[0] for v in latent.values()]
    dispute=primary and (fallback[0]==text or clean(fallback[0])==x) and agreement19.confused(track,text)
    fast=(list(tempo19.zones(track,text,len(raw)//32,full))
          if primary and clean(fallback[0])==x else [])
    suspect=bool(alternates and qualifier19.trigger(alternates,text))
    ranked=(list(quorum19.locate(track,text)) if primary and not terms and clean(fallback[0])==x
            and getattr(getattr(editor,'heads',None),'choice',None) is not None else [])
    # A sustained conflicting voice blocks automatic interleaving even
    # when it is clear enough to provide a time for manual listen-back.
    side=(presence19.review(alternates,text,raw,recognizer,full=full,terms=terms,editor=editor)
          if primary and alternates else None)
    rushed=list(rapid19.zones(track,text,len(raw)//32)) if primary and alternates else []
    supplied=(not primary and not loss and packet is not None and clean(packet['heard'][0])!=x and
              any(stitch19.alignments(text,packet['heard'])))
    if not side and lost:
        side=lost.mark(len(raw)//32)
        crowded=lost.region
    if not side and crowded:
        side=crowd19.flag(alternates,text,crowded,len(raw)//32,full=full)
    if side:
        if packet is not None and packet['heard'][0]!=text:
            return text,dict(staleAudio=1)
        auxiliary19.attach(editor,recognizer,raw,text,side,crowded,full,terms)
        return text,details(dict(side,review=1),len(raw))
    open_review=(primary and not terms and clean(fallback[0])==x and not (lost or crowded)
                 and getattr(getattr(editor,'heads',None),'choice',None) is not None)
    if open_review and observations is not None:
        observations.update(pcm=raw,track=track,views=alternates,packet=packet)
    weak=(list(coalesce19.regions(track,text))
          if open_review else [])
    localization=getattr(editor,'config',{}).get('localization')
    boundary=(spot19.scan(getattr(editor.heads,'junction',None),track,text,len(raw)//32,
                          posterior=localization in ('posterior','envelope'),
                          pcm=raw if localization=='envelope' else None)
              if open_review else None)
    opening=(onset19.zone(track,text,raw) if open_review else None)
    if not ((boundary and boundary.trigger(full)) or weak or concern or ranked or rushed or supplied or suspect or fast or regions or edges or mixed or full or loss or slots or prefix or shifted or fading or fragments or caution or dispute):
        # Detect a clipped subject after a short false start even when all
        # full-length views would agree. No other editing path is activated.
        if boundary and boundary.posterior:
            log={}
            manual=wings19.verify(boundary,raw,recognizer,log)
            if manual:
                return text,details({**log,**manual},len(raw))
        if opening:
            readings=packet or review(recognizer,raw,initial=initial)
            if readings['heard'][0]!=text:
                return text,dict(staleAudio=1)
            found=onset19.inspect(editor,recognizer,text,raw,opening,readings['heard'][1:])
            if found:
                return text,details(found,len(raw))
        return fallback
    trace=dict(review=1,detected=int(bool(regions or edges or slots or prefix or shifted or fading or fragments)),
               possibleMulti=int(bool(multi or edges or slots or prefix or shifted or fading or fragments)),
               softSlots=len(slots),fragments=len(fragments),shifted=len(shifted),fading=int(bool(fading)),
               regions=len(regions),edgeCount=len(edges))
    if packet is None:
        packet=review(recognizer,raw,initial=initial)
    scripts=packet['heard']
    if observations:
        observations['packet']=packet
    if initial is not None and initial!=scripts[0]:
        return text,dict(staleAudio=1)
    # Only a local, time-supported replacement of a supplied draft is permissible.
    note={}
    if primary and alternates:
        alert=alerts19.markers(alternates,text,len(raw)//32,scripts[1:])
        if not alert or not alert['important']:
            alert=alerts19.crossing(alternates,text,len(raw)//32,scripts[1:]) or alert
        if alert:
            trace['detected']=1
            trace['possibleMulti']=int(bool(trace['possibleMulti'] or alert['multi']))
            if alert['important']:
                return text,details({**trace,**alert},len(raw))
            note=alert
    if initial is None and clean(scripts[0])!=x:
        y,info=infer(track,text,raw,packet,regions)
        if y!=text and (not loss or (loss=='tail')==bool(info.get('tail'))):
            return y,details({**trace,**info},len(raw))
        if info.get('manual'):
            note=info
        elif supplied:
            extra=stitch19.validate(track,text,raw,scripts,recognizer)
            if extra:
                value,stats=extra
                return value,details({**trace,**stats},len(raw))
    if loss:
        y,info=patch(text,raw,packet,loss)
        if y!=text:
            y,info=finish(text,y,info)
            # The user identified an interrupted region. Retain the 1.8 policy
            # with an extra likelihood veto when a reliable path is available.
            b,a=track.likelihood(text),track.likelihood(y)
            if b is None or a is None or a-b>0:
                return y,details({**trace,**info},len(raw))
        return text,details({**trace,**info,**note},len(raw))
    if regions:
        near=[(key,recognizer.decode(wave)) for key,wave in focused(track,raw,regions)]
        trace['windows']=len(near)
        y,info=decision(track,text,regions,scripts,near)
        if y!=text:
            return y,details({**trace,**info},len(raw))
        if info.get('manual') and info.get('multi'):
            note=note or info
    if (mixed or prefix) and callable(getattr(recognizer,'mandarin',None)):
        hints=[recognizer.mandarin(wave) for wave in views(raw)]
        trace['languageViews']=3
        languages=[*scripts[1:],*hints]
        y,info=switchback19.correct(track,text,languages)
        if y!=text:
            return y,details({**trace,**info},len(raw))
        if mixed and switchback19.surrounded(track,text,boundary=True):
            peers=alternates[1:]
            if not peers:
                clips=list(phase19.audio_views(raw))
                if len(clips)==len(phase19.PHASES):
                    peers=editor.shifted(recognizer.models,clips)
            match=switchback19.corroborate(track,text,languages,peers)
            if match:
                return match[0],details({**trace,**match[1]},len(raw))
        if prefix:
            addition=attribution19.head(track,text,languages)
            if addition:
                result=attribution19.evaluate(editor,recognizer,track,text,raw,addition,full)
                if result:
                    return result[0],details({**trace,**result[1]},len(raw))
    if slots:
        pool=attribution19.readings(track,text,slots,scripts[1:])
        if latent:
            pool=[c for c in pool if c.votes==2 and 2<=len(c.word)<=4 and c.major>=2 and
                  c.left in latent and latent[c.left][1] in track.alphabet.split(c.word)[0].alternatives]
        if len(pool)==1:
            result=attribution19.evaluate(editor,recognizer,track,text,raw,pool[0],full)
            if result:
                y,info=result
                if latent:
                    info['compressedVotes']=latent[pool[0].left][2]
                info['windows']=trace.get('windows',0)+info.get('windows',0)
                return y,details({**trace,**info},len(raw))
    if shifted or fading:
        inspect=listener if listener is not None else lambda clip:editor.acoustic(recognizer.models,clip)
        offers=list(phase19.claims(track,text,shifted,scripts[1:])) if shifted else []
        if not offers and fading:
            fade=phase19.fade_claim(text,scripts[1:],fading)
            if fade:
                offers.append(fade)
        if len(offers)==1:
            proof=phase19.assess(editor,text,raw,track,recognizer,offers[0],inspect,
                                     allow_soft=open_review and boundary is not None and boundary.posterior)
            if proof:
                y,info=proof
                if (info.get('manual') and info.get('coreHits',0)>=3 and
                        (alerts19.IMPORTANT.fullmatch(offers[0].word) or alerts19.MODAL.fullmatch(offers[0].word))):
                    info.update(important=1,listenFor=offers[0].word)
                info['windows']+=trace.get('windows',0)
                return y,details({**trace,**info},len(raw))
        if not offers and shifted:
            links=list(seams19.splice(track,text,shifted,scripts[1:]))
            if len(links)==1:
                proof=seams19.bridge_evidence(editor,track,text,raw,recognizer,links[0])
                if proof:
                    y,info=proof
                    info['windows']+=trace.get('windows',0)
                    return y,details({**trace,**info},len(raw))
    if fragments:
        repair=seams19.fragments(editor,track,text,raw,recognizer,fragments[0])
        if repair:
            y,info=repair
            info['windows']+=trace.get('windows',0)
            return y,details({**trace,**info},len(raw))
    if open_review and not note:
        for edge in edges:
            result=trailing19.examine(editor,recognizer,track,raw,text,edge,scripts[1:],trace)
            if result:
                y,info=result
                return y,details({**trace,**info},len(raw))
    if not note:
        for edge in edges:
            heard={name:recognizer.decode(pcm) for name,pcm in edges19.windows(raw,edge)}
            trace['windows']=trace.get('windows',0)+len(heard)
            note=isolated(track,text,edge,heard) or {}
            if note:
                break
    if full and not note:
        # Optional, slower pass for quiet speech between adjacent anchors.
        # Waveform energy or an overlap alone may never authorize a change.
        import islands19
        recheck=listener if listener is not None else lambda clip:editor.acoustic(recognizer.models,clip)
        for zone in islands19.locate(track,text,raw,full=True):
            pieces=[(i,clip,recognizer.decode(clip)) for i,clip in islands19.views(raw,zone)]
            trace['windows']=trace.get('windows',0)+len(pieces)
            finding=islands19.evidence(track,text,zone,pieces,recheck)
            if finding:
                y,info=finding
                return y,details({**trace,**info,'detected':1,'possibleMulti':1},len(raw))
    if note:
        return text,details({**trace,**note},len(raw))
    if fast:
        trace['tempoRegions']=len(fast)
        correction=tempo19.verify(editor,recognizer,track,text,raw,fast,scripts[1:],alternates,trace)
        if correction:
            y,info=correction
            return y,details({**trace,**info},len(raw))
    if primary and clean(fallback[0])==x:
        patch0=agreement19.verify(editor,recognizer,raw,track,text,scripts[1:],alternates)
        if patch0:
            y,info=patch0
            if info.get('added'):
                trace['detected']=1
                if info['added']>=2:
                    trace['possibleMulti']=1
            return y,details({**trace,**info},len(raw))
    if ranked:
        proof=quorum19.verify(editor,track,text,ranked,raw,recognizer,scripts[1:],alternates)
        if proof:
            y,info=proof
            info['windows']+=trace.get('windows',0)
            trace.update(detected=1)
            return y,details({**trace,**info},len(raw))
    if open_review:
        proof=coalesce19.verify(editor,track,text,weak,raw,recognizer,scripts[1:],alternates)
        if proof:
            y,info=proof
            info['windows']+=trace.get('windows',0)
            if info.get('accepted'):
                trace.update(detected=1)
                if info.get('added',0)>=2:
                    trace['possibleMulti']=1
            return y,details({**trace,**info},len(raw))
        if getattr(track,'simultaneous',None) is not None:
            proof=echoes19.verify(editor,track,raw,text,scripts[1:],recognizer)
            if proof:
                y,info=proof
                info['windows']+=trace.get('windows',0)
                return y,details({**trace,**info},len(raw))
    if primary and alternates and clean(fallback[0])==x:
        extra=qualifier19.verify(recognizer,alternates,text,raw,scripts[1:],trace)
        if extra:
            return text,details({**trace,**extra},len(raw))
    if rushed and clean(fallback[0])==x:
        extra=rapid19.verify(recognizer,raw,text,rushed,scripts[1:],trace)
        if extra:
            return text,details({**trace,**extra},len(raw))
    saved=None
    if concern and alternates:
        proof=residual19.verify(editor,recognizer,raw,text,concern,scripts[1:],alternates,trace,
                                full=full,terms=terms)
        if proof:
            out,info=proof
            if not boundary or not info.get('gapReview') or info.get('incompleteCheck'):
                return out,details({**trace,**info},len(raw))
            saved=info
    if boundary:
        proof=spot19.verify(editor,recognizer,track,text,raw,boundary,scripts[1:],alternates,trace,full)
        if proof:
            out,info=proof
            if saved and not info.get('accepted') and not info.get('incompleteCheck'):
                lo,hi=info['reviewMs']
                a,b=saved['reviewMs']
                if lo<b and a<hi:
                    info={**saved,**info,'reviewMs':[min(lo,a),max(hi,b)]}
                else:
                    info=saved
            return out,details({**trace,**info},len(raw))
    if saved:
        return text,details({**trace,**saved},len(raw))
    if opening and not note and not saved:
        check=onset19.inspect(editor,recognizer,text,raw,opening,scripts[1:])
        if check:
            return text,details({**trace,**check},len(raw))
    value,stats=fallback
    return value,details({**trace,**note,**stats},len(raw))


def allow_revision(audit,trace):
    """Do not collapse two people into one person's change of mind."""
    if any(audit.get(k) for k in ('overlap','presence','hiddenSpeech','incompleteCheck','important')):
        return False
    return not (audit.get('manual') and (trace.get('adjacentRepair') or trace.get('linkedSentence') or trace.get('spontaneous')))


def clean_preview(editor,text,*,draft=None):
    """Optional display only. Permit just the inherited filler removal and punctuation."""
    if not text or not valid(text):
        return text
    x=clean(text)
    if not re.search('[嗯呃]',x) or re.search('答复|回应|应声|点头|原话|逐字|语气词|口头禅|原封|照录',text):
        return text
    out,trace=editor.tidy(text) if draft is None or draft[0]==text else draft
    y=clean(out)
    if len(y)<len(x) and re.sub('[嗯呃]','',x)==re.sub('[嗯呃]','',y):
        return out
    return text


def term_change(text,result,terms):
    from polish19 import term_change as changed
    return changed(text,result,terms)


def matched(text,heard):
    def norm(s):
        return re.sub(r'[\W_]+','',unicodedata.normalize('NFKC',s).casefold())
    a,b=norm(text),norm(heard)
    return bool(len(a)>=2 and b and SequenceMatcher(None,a,b,autojunk=False).ratio()>=.45)


def repair(editor,text,pcm,recognizer,*,loss=None,terms=(),full=False,context='',
           packet=None,listener=None,draft=None):
    """Repair a supplied short draft. Never substitute an unconfirmed semantic edit."""
    pcm=checked(pcm)
    if not isinstance(text,str) or not 2<=len(text)<=160 or '\n' in text:
        return text,dict(protected=1)
    if packet is None:
        packet=review(recognizer,pcm)
    if not validate_packet(packet,pcm):
        return text,dict(staleAudio=1)
    if not matched(text,packet['heard'][0]):
        return text,dict(mismatch=1)
    # This API only emits an accepted acoustic repair. Do not spend a
    # full text inference on an unconfirmed fallback that will be discarded.
    if draft is None:
        draft=(text,{})
    # A user may paste exactly the native draft and attach its recording.
    # Re-enable the whole set of natural-loss checks only for this exact
    # match. An edited draft (even punctuation) stays on the external path.
    fresh=loss is None and packet['heard'][0]==text
    value,trace=request(editor,text,pcm,recognizer,loss=loss,terms=terms,full=full,context=context,
                        packet=packet,listener=listener,draft=draft,initial=text if fresh else None)
    if fresh and trace.get('accepted'):
        # The missing-words command never authorizes a substitute word
        # or a rewrite of an intact phrase in a submitted draft.
        a,b,word=span(clean(text),clean(value))
        if a!=b or not word:
            return text,dict(accepted=0,added=0,keepDraft=1)
        trace=dict(trace,sameDraft=1,added=len(word))
    if (not loss and not trace.get('accepted') and not trace.get('important')
            and not trace.get('manual') and not trace.get('silent') and not trace.get('staleAudio')
            and activity(pcm)>=10 and clean(text)!=clean(packet['heard'][0])):
        # This separate path tests a spurious sentence end in an external
        # block draft. Never use an unconfirmed change from the editor.
        checked_gap=rejoin19.check(editor,text,pcm,recognizer,packet['heard'],listener)
        if checked_gap:
            value,trace=checked_gap
    if (not trace.get('accepted') and not terms and not context and not loss and not fresh
            and clean(text)!=clean(packet['heard'][0]) and valid(text)
            and not any(trace.get(k) for k in ('staleAudio','protected','silent','incompleteCheck','presence',
                                              'overlap','hiddenSpeech','mismatch','spellingReview'))
            and (not trace.get('manual') or trace.get('boundaryRead') or trace.get('localSeam'))
            and (not trace.get('important') or trace.get('boundaryRead') or trace.get('localSeam'))):
        import attachment19
        proof=attachment19.examine(editor,recognizer,pcm,listener,text,packet['heard'],trace)
        if not proof and not trace.get('important'):
            import continuity19
            proof=continuity19.verify(editor,recognizer,pcm,listener,text,packet['heard'],trace)
        if proof:
            value,trace=proof
    if not trace.get('accepted'):
        return text,dict(trace,added=0,accepted=0)
    if term_change(text,value,terms):
        return text,dict(keepTerm=1)
    return value,trace


def recognize(editor,pcm,recognizer,*,terms=(),full=False,context=''):
    """Return the initial draft, verified output and audit metadata for a short turn."""
    raw=checked(pcm)
    if activity(raw)<8:
        return '','',dict(silent=1)
    if hasattr(recognizer,'transcribe'):
        x,meta=recognizer.transcribe(raw)
    else:
        x,meta=recognizer.decode(raw),{}
    if not x:
        return '','',dict(empty=1)
    value,trace=request(editor,x,raw,recognizer,initial=x,terms=terms,full=full,context=context)
    if term_change(x,value,terms):
        value,trace=x,dict(keepTerm=1)
    if meta.get('status'):
        trace=dict(trace,interrupted=1,retries=meta['attempts']-1)
    return x,value,trace


def tag(trace):
    if trace.get('overlap'):
        return 'overlap'
    if trace.get('presence'):
        return 'presence'
    if trace.get('junctionReview'):
        return 'check'
    if trace.get('gapReview'):
        return 'gap'
    if trace.get('rush'):
        return 'rapid'
    if trace.get('important'):
        return 'critical'
    if trace.get('leadingReview'):
        return 'edge'
    if trace.get('verifiedWord') and not trace.get('added'):
        return 'verified'
    if trace.get('restart'):
        return 'restart'
    if trace.get('spokenLanguage'):
        return 'language'
    if trace.get('accepted'):
        return 'restored'
    return 'review'


def marker(segment,offset,trace,terms=()):
    lo,hi=trace['reviewMs']
    result=dict(segment=segment,startMs=offset+lo,endMs=offset+hi,kind=tag(trace))
    cue=hint(trace)
    if cue and not terms:
        result['listenFor']=cue
    if trace.get('manual') and not trace.get('accepted') and trace.get('isolateMs'):
        start,stop=trace['isolateMs']
        if 0<=start<stop and 560<=stop-start<=7000:
            result['isolateMs']=[start+offset,stop+offset]
            question=(trace.get('questionViews')==trace.get('separatedViews')==4
                      and trace.get('separatedPhones',0)>=3)
            if (not terms and trace.get('separatedViews',0)>=3 and trace.get('separatedPhones',0)>=2
                    and auxiliary19.allowed(trace.get('excerpt'),question=question)):
                result['excerpt']=trace['excerpt']
    if (not terms and trace.get('presence') and trace.get('manual') and
            not trace.get('accepted') and trace.get('excerptViews',0)>=6 and
            trace.get('excerptPhones',0)>=4 and presence19.permitted(trace.get('excerpt'))):
        result['excerpt']=trace['excerpt']
    return result


def transcribe_pcm(editor,pcm,recognizer,progress=None,*,full=False,terms=(),context=''):
    """A single WAV request. Keep caller context separate from this file."""
    if not isinstance(context,str):
        raise TypeError('Expected plain text context')
    sections=list(ranges(pcm))
    draft=[]
    output=[]
    stats=Counter()
    marks=[]
    parts=[]
    for i,(a,b) in enumerate(sections,1):
        if progress:
            progress(i,len(sections))
        text,y,trace=recognize(editor,pcm[a:b],recognizer,terms=terms,full=full,
                               context='\n'.join(filter(None,(context[-384:],*draft)))[-384:])
        stats.update({k:v for k,v in trace.items() if type(v) in (int,bool) and k!='added'})
        if trace.get('accepted'):
            stats['added']+=int(trace.get('added',0))
        if not text:
            continue
        draft.append(text)
        output.append(y)
        parts.append([a//32,b//32])
        if 'reviewMs' in trace:
            marks.append(marker(len(output),a//32,trace,terms))
    if not draft:
        raise ValueError('录音中没有可识别的语音')
    return '\n'.join(draft),'\n'.join(output),dict(stats,segments=len(draft),times=parts,markers=marks)

def transcribe(editor,file,recognizer,progress=None,*,full=False,terms=(),context=''):
    """One local WAV, no transcript or feature cache on disk."""
    return transcribe_pcm(editor,read_pcm(file),recognizer,progress,full=full,terms=terms,context=context)

