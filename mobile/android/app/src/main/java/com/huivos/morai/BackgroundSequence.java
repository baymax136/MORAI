package com.huivos.morai;

import java.util.Arrays;
import static com.huivos.morai.SpeechSpeakerCheck.similarity;

// A long video sentence can span several ASR endpoints. Only reuse a
// separately confirmed background speaker, never a window of mixed audio.
final class BackgroundSequence {
    private float[] anchor;
    private int last, hops;
    private boolean distinct;

    // A fraction of a second at stop cannot establish a speaker. Only
    // borrow the immediately preceding, fully covered, distant speaker.
    boolean canEnd(SpeakerTurn t,int gap,int refs) {
        return distinct && anchor!=null && hops==0 && refs==3 && t.stopped && !t.incomplete &&
            t.frameId==last+1 && gap>=0 && gap<=960 && t.length<SpeechWindow.RATE && t.frames>=16;
    }

    double agreement(float[] v) {
        return anchor==null || v==null ? Double.NaN : similarity(anchor,v);
    }

    private boolean covered(SpeakerTurn turn, int refs) {
        if (turn.frameId<=0 || turn.incomplete || turn.enrolled || refs<2 ||
            turn.frames<45 || turn.length>9*SpeechWindow.RATE || !(turn.high<.32) ||
            turn.opening==null || turn.previous==null || turn.readings.size()<2) return false;
        int covered=0;
        for (var r:turn.readings) {
            if (r.start()>covered || !(r.score()<.32)) return false;
            covered=Math.max(covered,r.end());
        }
        return covered==turn.frames;
    }

    boolean continues(SpeakerTurn turn,float[] whole,int gap,int refs) {
        if (anchor==null || whole==null || turn.frameId!=last+1 || hops>=3 ||
            gap<0 || gap>1200 || !covered(turn,refs)) return false;
        double match=similarity(anchor,whole);
        turn.backgroundMatch=match;
        // Compare both edges to the original anchor. Never chain by
        // replacing it with successively less similar clips.
        return match>=.65 && similarity(anchor,turn.opening)>=.56 &&
            similarity(anchor,turn.previous)>=.56;
    }

    void finish(SpeakerTurn turn,float[] whole,boolean enabled,int refs) {
        if (!enabled || whole==null || !"candidate".equals(turn.reason) ||
            !turn.confirmed || !covered(turn,refs)) {
            clear();
            return;
        }
        if ("sequence".equals(turn.detail)) {
            last=turn.frameId;
            hops++;
            return;
        }
        clear();
        anchor=whole.clone();
        distinct=turn.high<.16 && turn.frames>=50;
        last=turn.frameId;
    }

    void clear() {
        if (anchor!=null) Arrays.fill(anchor,0f);
        anchor=null;
        distinct=false;
        last=hops=0;
    }
}
