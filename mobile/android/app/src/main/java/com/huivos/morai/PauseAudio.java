package com.huivos.morai;

import java.util.Arrays;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import static com.huivos.morai.SpeechWindow.*;

// Ring on the capture thread, owned clips on the comparison worker. The
// pre-roll belongs to the utterance, never to either reference. These
// buffers are local to one recording and never leave the phone.
final class PauseAudio {
    static final int WIDTH=48*FRAME;
    private final float[] ring=new float[2*WIDTH+LEAD];
    private final Set<Clip> pending=ConcurrentHashMap.newKeySet();
    private int next,size;
    // Bounded history since the most recent *recognized* turn. An empty
    // decoder endpoint may split the soundtrack right before stop.
    private static final int BEFORE=28*FRAME;
    private final float[] recent=new float[BEFORE+RATE];
    private int head,available;
    private Ending pendingEnd;

    void observe(float[] block) {
        for (float v:block) {
            recent[head++]=v;
            if (head==recent.length) head=0;
        }
        available=Math.min(recent.length,available+block.length);
    }

    void boundary() {
        Arrays.fill(recent,0f);
        head=available=0;
    }

    record Ending(float[] before,float[] speech) {
        void clear() { Arrays.fill(before,0f); Arrays.fill(speech,0f); }
        private static double level(float[] input) {
            double sum=0;
            for (float sample:input) sum+=sample*sample;
            return Math.sqrt(sum/input.length);
        }
        boolean quiet(double owner) {
            double a=level(before),b=level(speech);
            return a>.003 && b>.003 && Math.max(a,b)<owner*.48 && b<a*3 && a<b*3;
        }
    }

    Ending ending(int samples) {
        if (samples<12*FRAME || samples>=RATE || available<BEFORE+samples) return null;
        float[] before=new float[BEFORE],speech=new float[samples];
        int from=(head+recent.length-BEFORE-samples)%recent.length;
        for(int i=0;i<BEFORE;i++) before[i]=recent[(from+i)%recent.length];
        for(int i=0;i<samples;i++) speech[i]=recent[(from+BEFORE+i)%recent.length];
        if (pendingEnd!=null) pendingEnd.clear();
        pendingEnd=new Ending(before,speech);
        return pendingEnd;
    }

    void idle(float[] block) {
        observe(block);
        for (float v:block) {
            ring[next++]=v;
            if (next==ring.length) next=0;
        }
        size=Math.min(size+block.length,ring.length);
    }

    // Borrow one second of the adjacent pause, excluding ASR pre-roll.
    // It is an independent comparison, never used to enroll the owner.
    float[] preceding(int lead) {
        int n=32*FRAME;
        if (lead<0 || lead>LEAD || size<n+lead) return null;
        float[] samples=new float[n];
        int from=(next+ring.length-n-lead)%ring.length;
        for (int i=0;i<n;i++) samples[i]=ring[(from+i)%ring.length];
        return samples;
    }

    Clip begin(int lead) {
        Clip clip=null;
        if (lead>=0 && lead<=LEAD && size>=2*WIDTH+lead && pending.size()<2) {
            clip=new Clip();
            int start=(next+ring.length-2*WIDTH-lead)%ring.length;
            for (int i=0;i<2*WIDTH+lead;i++) {
                float v=ring[(start+i)%ring.length];
                if (i<WIDTH) clip.first[i]=v;
                else if (i<2*WIDTH) clip.last[i-WIDTH]=v;
                else clip.speech[clip.used++]=v;
            }
            pending.add(clip);
        }
        if (size>0) Arrays.fill(ring,0);
        size=next=0;
        return clip;
    }

    void close() {
        boundary();
        if (pendingEnd!=null) { pendingEnd.clear(); pendingEnd=null; }
        Arrays.fill(ring,0);
        next=size=0;
        for (Clip c:pending) c.clear();
    }

    final class Clip {
        final float[] first=new float[WIDTH],last=new float[WIDTH],speech=new float[3*RATE];
        int used;
        boolean append(float[] block) {
            if (used+block.length>speech.length) { clear(); return false; }
            System.arraycopy(block,0,speech,used,block.length);
            used+=block.length;
            return true;
        }
        private double rms(float[] input,int n) {
            double sum=0;
            for(int i=0;i<n;i++) sum+=input[i]*input[i];
            return Math.sqrt(sum/n);
        }
        boolean audible() {
            return used>=RATE && Math.min(rms(first,WIDTH),rms(last,WIDTH))>.003;
        }
        boolean quietSpeech(double owner) {
            if (used<RATE || !(owner>0)) return false;
            double a=rms(first,WIDTH), b=rms(last,WIDTH), c=rms(speech,used);
            return c>.003 && Math.max(a,Math.max(b,c))<owner*.55 && c<Math.max(a,b)*2.2;
        }
        void clear() {
            Arrays.fill(first,0); Arrays.fill(last,0); Arrays.fill(speech,0);
            used=0;
            pending.remove(this);
        }
    }
}
