"""Look for voiced islands that lie beyond the first or last matched syllable."""
from dataclasses import dataclass
import re
import numpy as np
from alignment19 import LATIN
from listen19 import moment,quiet,waveform
from audio18 import checked


@dataclass(frozen=True)
class Edge:
    side:str
    # Audio samples, relative to this request.
    start:int
    stop:int
    expanded:tuple
    units:int
    unmatched:int
    strength:float


def clean_wave(signal):
    """Gentle high-pass and stationary floor suppression; never synthesize missing audio."""
    # 20 ms hop, 40 ms Hann analysis with weighted overlap-add.
    x=signal.astype(np.float32)
    n=640
    step=160
    x=np.pad(x,(n,n+step-len(x)%step))
    blocks=np.lib.stride_tricks.sliding_window_view(x,n)[::step]
    taper=np.hanning(n)
    freq=np.fft.rfft(blocks*taper)
    band=np.arange(n//2+1)*16000/n
    p=np.abs(freq)
    floor=np.percentile(p[3:-3],17,axis=0)
    mask=np.clip(1.-(.82*floor[None,:]/np.maximum(p,1.))**1.8,.14,1.)
    highpass=np.clip((band-65.)/150,.025,1.)
    out=np.fft.irfft(freq*mask*highpass)*taper
    dst=np.zeros(len(x))
    den=np.zeros(len(x))
    for i in range(len(out)):
        start=i*step
        dst[start:start+n]+=out[i]
        den[start:start+n]+=taper*taper
    raw=dst[n:n+len(signal)]/np.maximum(den[n:n+len(signal)],1.e-5)
    gain=min(110.,14000/max(1.,float(np.percentile(np.abs(raw),99.4))))
    return np.rint(np.clip(raw*gain,-32000,32000)).astype('<i2')


def voiced(signal):
    if len(signal)<4000:
        return 0.
    x=np.lib.stride_tricks.sliding_window_view(signal,480)[::240].astype(np.float32)
    spectrum=np.abs(np.fft.rfft(x*np.hanning(480)))[:,4:107]
    power=np.square(spectrum)
    level=np.sqrt(power.sum(1))/210
    high=level>max(14.,.2*float(np.percentile(level,90)),1.23*float(np.percentile(level,12)))
    tone=(power.max(1)>power.sum(1)*.119)&(power[:,:45].sum(1)>power.sum(1)*.62)
    return float(np.count_nonzero(tone&high)*.015)


def find(track,text,pcm):
    wave=np.frombuffer(checked(pcm),'<i2')
    units,_,matches=track.hypotheses(text)
    if len(matches)<min(4,len(units)) or not matches or len(matches)<.45*len(units):
        return []
    found=[]
    for side in ('prefix','suffix'):
        first=side=='prefix'
        units0=units if first else units[::-1]
        i,j=matches[0] if first else matches[-1]
        if not first:
            i,j=len(units)-1-i,len(track.events)-1-j
        if i>2 or j-i<0 or any(u.number for u in units0[:i+1]):
            continue
        # Back-project one or two possible mismatched anchor phones; never crop into them.
        k=j-i
        ev=track.events if first else track.events[::-1]
        def position(e):
            return max(0,min(len(wave),moment(e) if first else len(wave)-moment(e)))
        limit=position(ev[k])
        if limit<10560 or limit>16000*10:
            continue
        if k==0 and limit<16000:
            continue
        estimate=position(ev[k-1]) if k else 0
        between=limit-estimate
        if k<2 and between<4000 and limit<17300:
            continue
        a=wave if first else wave[::-1]
        cut=quiet(a,limit-min(5200,max(1760,between*.45)),min(3000,max(520,between*.26)))
        if cut<7900:
            continue
        if k<2:
            def measure(x):
                return np.lib.stride_tricks.sliding_window_view(x,320)[::160].std(-1)
            low,high=np.percentile(measure(a[:cut]),[10,90])
            body=np.percentile(measure(a),90)
            if (high<max(22.,.075*body) or high<low*(1.45 if k else 2.65)):
                continue
        active=voiced(a[:cut])
        if active<(.195 if k>=2 else .245):
            continue
        wide=min(len(wave),max(limit+int(.67*16000),position(ev[min(len(ev)-1,k+4)])+2800))
        lo,hi=(0,cut) if first else (len(wave)-cut,len(wave))
        expand=(0,wide) if first else (len(wave)-wide,len(wave))
        found.append(Edge(side,lo,hi,expand,i,k,active))
    return found


def windows(raw,edge):
    wave=np.frombuffer(checked(raw),'<i2')
    clip=wave[edge.start:edge.stop]
    for mode,signal,speed,pad in (
        ('solo',clip,1.,1600),('isolated',clean_wave(clip),.969,2832),
        ('neighbor',clean_wave(wave[slice(*edge.expanded)]),1.,960)):
        view=waveform(signal,speed,pad)
        if view is not None:
            yield mode,view
