"""Check whether weak speech survived under another framing of the same PCM.

Pitch-preserving overlap-add uses only local waveform correlation. Native
decoding never receives a prompt or target word. All rates operate on
16 kHz mono signed PCM and callers limit clips to 17.1 seconds.
"""
import numpy as np
from audio18 import MAX_PCM

def stretch(raw,tempo):
    """Fixed pitch. Pick the closest waveform phase for each 20 ms overlap."""
    x=np.frombuffer(raw,dtype='<i2').astype('f')
    n=len(x)
    hop=320
    radius=110
    if n<3*hop or tempo==1.:return raw
    m=int(n/tempo)
    if m+2*hop>MAX_PCM//2:return
    y=np.zeros(m+hop*2,'f')
    w=np.sin(np.linspace(0,np.pi/2,hop,dtype='f'))**2
    y[:hop*2]=x[:hop*2]
    x=np.pad(x,(0,3*hop))
    for i in range(hop,m,hop):
        pos=int(i*tempo+.5)
        lo=max(0,pos-radius);hi=min(pos+radius,n)
        a=y[i:i+hop]
        b=x[lo:hi+hop]
        corr=np.correlate(b,a,mode='valid')
        s=np.cumsum(np.r_[np.float32(0),b*b],dtype='d')
        dot=(np.dot(a,a)+.5)*(s[hop:]-s[:-hop]+.5)
        score=corr/np.sqrt(dot)-.06*((np.arange(len(corr))+lo-pos)/radius)**2
        j=int(np.argmax(score))+lo
        y[i:i+hop]=a*(1-w)+x[j:j+hop]*w
        y[i+hop:i+2*hop]=x[j+hop:j+hop*2]
    return np.clip(np.rint(y[:m]),-32768,32767).astype('<i2').tobytes()

def lift(raw,mix=.3,high=0.):
    s=np.frombuffer(raw,dtype='<i2').astype('f')
    y=s-high*np.r_[s[0],s[:-1]]
    n=len(y)
    power=np.cumsum(np.r_[0.,np.pad(y,(720,720))**2],dtype='d')
    rms=np.sqrt(np.maximum(0.,power[1441:]-power[:-1441])/1441.+150**2)
    ref=np.percentile(rms,89)
    y=y*np.clip(ref/rms,.65,6.)**mix
    m=max(1.,float(np.abs(y).max()))
    y*=min(26000./m,20.)
    return np.clip(np.rint(y),-32768,32767).astype('<i2').tobytes()

def rate(raw,tempo=1.,lead=0,trail=0):
    s=np.frombuffer(raw,dtype='<i2')
    n=int((len(s)-1)/tempo)
    if n+16*(lead+trail)>MAX_PCM//2:return
    if tempo==1.:data=raw
    else:data=np.rint(np.interp(np.arange(n)*tempo,np.arange(len(s)),s)).astype('<i2').tobytes()
    return b'\0'*(32*lead)+data+b'\0'*(32*trail)


def render(raw,plan):
    channel,tempo,kind,lead,trail=plan
    if channel=='level':
        raw=lift(raw,.8)
    elif channel=='tilt':
        raw=lift(raw,.55,.9)
    if kind=='pitch':
        return rate(raw,tempo,lead,trail)
    changed=stretch(raw,tempo)
    return rate(changed,1.,lead,trail) if changed else None

# Different frame offsets, spectrum and voicing. Unmodified waveform,
# independent level adjustment and pre-emphasis are distinct views.
DOWN=('plain',.885,'pitch',480,180)
UP=('plain',1.105,'pitch',165,320)
SLOW=('plain',.78,'hold',270,380)
RELAX=('plain',.89,'hold',230,380)
SHORT=('plain',1.10,'hold',350,380)
GAIN=('level',1.,'pitch',350,490)
RISE=('level',1.105,'pitch',165,320)
BASS=('level',.885,'pitch',480,180)
HIGH=('tilt',1.,'pitch',350,490)
BAND=('tilt',.885,'pitch',480,180)
EDGE=('tilt',1.1,'hold',350,380)
WIDE=('tilt',.78,'hold',270,380)
MILD=('level',.89,'hold',230,380)
LOCAL=('plain',1.,'pitch',310,350)

FRAMES={
    'start':(RELAX,SLOW,RISE,DOWN,WIDE,UP),
    'end':(SLOW,BASS,HIGH,SHORT,WIDE,EDGE),
    'fast':(DOWN,SLOW,BASS,BAND,WIDE,('level',.67,'hold',310,380)),
    'mid':(RELAX,GAIN,UP,SHORT,RISE,EDGE),
}
CROPS={
    'start':((720,LOCAL),(1150,SLOW),(720,SLOW),(1150,LOCAL)),
    'end':((720,SLOW),(1150,LOCAL),(1150,HIGH),(720,MILD)),
    'fast':((720,BASS),(1150,SLOW),(1850,HIGH),(720,MILD)),
    'mid':((1470,EDGE),(1680,MILD),(850,UP),(1380,RISE),(1230,SHORT),(1580,GAIN)),
}

