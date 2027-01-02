"""Alert only to speech between anchors. Never supply words to the user.

The left clock has seen the preceding token. The right clock has *not*
seen the next token. Look for audio evidence of distinct syllables before
the next unchanged CTC anchor. A pause, breath, stutter or isolated extra
phone does not by itself warrant a review. All proposals are request-local.
"""
import numpy as np
from clockwave19 import milliseconds

LIGHT=frozenset('a o e en n er ya wa la na me ma ne yo ba ai ha EN'.split())


def peak(track,lo,hi,char,aim):
    ids=track.alphabet.mapping.get(char)
    if not ids or lo>=hi:return -1,-30.
    curve=track.logp[lo:hi,list(ids)].max(1)
    idx=int((curve-.13*np.abs(np.arange(len(curve))+lo-aim)).argmax())
    return idx+lo,float(curve[idx])


def support(track,ms,x,p,l,r):
    f=len(track.logp)
    if not 0<p<len(x)-1 or not 0<l<r<f or x[p-1]==x[p]:return
    if x[p]==x[p+1]:return
    lh,ll=peak(track,max(0,l-3),min(f,l+3),x[p-1],l)
    rh,rl=peak(track,max(0,r-2),min(f,r+9),x[p],r+2)
    if not (0<=lh<rh and ll>-2.1 and rl>-1.9 and 3<=rh-r<=8 and rh-lh>=6):return
    if np.max(track.simultaneous[lh:rh+1,0])>.14:return
    ps=track.alphabet.mapping
    near=set(sum((ps.get(u,())for u in x[max(0,p-2):p+2]),()))
    sites=[]
    for t in range(max(lh+2,r-2),rh):
        row=track.logp[t,1:]
        j=int(row.argmax())+1
        if j in near or track.alphabet.names[j]in LIGHT:continue
        value=float(row[j-1])
        if -3.95<=value<=.01:sites.append((t,j,value))
    if len({j for t,j,s in sites})<2 or max(s for t,j,s in sites)<-2.9:return
    if sites[-1][0]-sites[0][0]<2:return
    start,end=milliseconds(sites[0][0]),milliseconds(sites[-1][0])
    if not 0<=start<end<=ms:return
    return [max(0,start-595),min(ms,end+690)]


def review(scene,first,second,track,ms):
    if not (len(first)==len(second)==len(scene.x)+1):return
    # A clean omission and a plausible multisyllable reading should both
    # be likely. Exclude strong signs of rhotic suffixes and substitutions.
    scores=(first+second)*.5
    high=((np.minimum(first[:,1],second[:,1])>=.79)&(scores[:,1]>=.84)&
          (scores[:,7]>=.81)&(scores[:,0]>=.8)&(scores[:,2]>=.8)&(scores[:,9]>=.53)&
          (scores[:,4]>=.51)&(scores[:,5]>=.78)&(scores[:,8]<=.45))
    found=[]
    for p in map(int,np.flatnonzero(high)):
        l,r=round(float(scene.before[p])),round(float(scene.after[p]))
        if not 4<=r-l<=14 or scene.slots[p].concurrent>.14:continue
        interval=support(track,ms,scene.x,p,l,r)
        if interval:found.append(interval)
    if len(found)==1:return found[0]

