"""Waveform evidence for silent-looking alignment gaps.

Summarize the shape and movement of the energy in several frequency bands
on the *original* recording. An envelope peak alone does not decide whether
speech is present. It is an input to the existing small position classifier.
"""
import numpy as np

# Drop some duplicate / correlated alignment channels. Keep the complete
# posterior statistics and the two independent free-decoding feature banks.
CHANNELS=(1,15,17,25,27,29,37,44,50,54,55,56)
STEP=160
WINDOW=np.hanning(400).astype('f')
BANDS=np.array((2,7,12,18,25,33,43,55,70,90,116,149,190,231))


def envelope(pcm):
    signal=np.frombuffer(pcm,'<i2').astype('f')
    if not 640<=len(signal)<=16000*25:
        raise ValueError('Unexpected duration for localization')
    # 25 ms Hann window, 10 ms hop. Subtract DC before zero padding.
    y=signal-np.mean(signal)
    frames=np.lib.stride_tricks.sliding_window_view(np.pad(y,(200,199)),400)[::STEP]
    power=np.abs(np.fft.rfft(frames*WINDOW,n=512,axis=1))**2
    bank=np.add.reduceat(power,BANDS,axis=1)[:,:-1]
    floor=np.maximum(.12,np.percentile(bank,10,axis=0))
    sub=np.maximum(0.,bank-.8*floor)
    peak=np.percentile(bank.sum(1),89)+.01
    # Compression leaves quiet, unstressed syllables visible.
    spectrum=np.log1p(1750*sub/peak)
    def smooth(v,n):
        width=2*n+1
        a=np.pad(v,((n+1,n),(0,0)),mode='edge').cumsum(0,dtype='d')
        return (a[width:]-a[:-width])/width
    bands=smooth(spectrum,1)
    strength=np.log1p(500*sub.sum(1)/peak)/6
    mass=bands[:,1:9].mean(1)/4.
    energy=smooth((.58*strength+.42*mass)[:,None],2).ravel()
    # A change of vowel and the onset of an unvoiced consonant have
    # different signatures even if their total amplitude is the same.
    delta=bands-np.vstack([bands[:1].repeat(3,axis=0),bands[:-3]])
    rise=np.maximum(0.,delta).mean(1)
    change=np.abs(delta-delta.mean(1,keepdims=True)).mean(1)
    audible=np.clip((energy-.31)*2.1,0.,1.)
    active=smooth(audible[:,None],4).ravel()
    crest=energy-smooth(energy[:,None],7).ravel()
    height=(np.lib.stride_tricks.sliding_window_view(np.pad(energy,5,mode='edge'),11).max(1))
    high=(energy>=height-1.e-6)&(energy>np.r_[energy[0],energy[:-1]])&(crest>.017)
    vowels=high*np.minimum(1.,crest*11.)*audible
    edge=smooth((change*active)[:,None],3).ravel()
    consonant=bands[:,8:].mean(1)
    # Eight frame statistics. Each boundary uses the same summaries even
    # when its two nearest anchors span several unaligned characters.
    a=np.column_stack((energy,active,active<.22,vowels,rise,edge,
                       np.abs(np.diff(energy,prepend=energy[0])),consonant))
    if not np.isfinite(a).all():
        raise ArithmeticError('Non-finite envelope')
    return a


def local(values,spans):
    lengths=len(values)
    times=np.array([(s.start,s.stop) for s in spans],dtype='i')
    # Neither anchor's centre should look like a separate syllable.
    cut=np.minimum(6,np.maximum(0,(times[:,1]-times[:,0])//40))
    left=np.clip(times[:,0]//10+cut,0,lengths-1)
    stop=np.maximum(left+1,np.minimum(lengths,(times[:,1]+9)//10-cut))
    grid=np.vstack((np.zeros((1,values.shape[1])),values.cumsum(axis=0)))
    total=grid[stop]-grid[left]
    avg=total/(stop-left)[:,None]
    # Peak height and the deepest valley are estimated on the interior.
    # Avoid a [boundaries,frames] allocation on long dictation turns.
    def extrema(i,j):
        z=values[i:j,0]
        return z.max(),z.min()
    top,low=np.array([extrema(i,j) for i,j in zip(left,stop)]).T
    rate=(grid[-1,3]+.5)/(len(values)+20.)
    features=np.column_stack((avg[:,0],total[:,1]/25.,avg[:,2],total[:,3]/1.4,
           total[:,4]/14.,total[:,5]/12.,total[:,6],avg[:,7]/2.,
           top,low,top-low,(total[:,3]-(stop-left)*rate)))
    return features.clip(-3.,3.).astype('f')


def replace(base,spans,pcm):
    out=base.copy()
    out[:,CHANNELS]=local(envelope(pcm),spans)
    return out
