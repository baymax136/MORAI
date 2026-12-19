package com.huivos.morai;

import static org.junit.Assert.*;
import static com.huivos.morai.SpeechWindow.*;
import java.util.Arrays;
import org.junit.Test;

public class SpeakerFocusTest {
    @Test public void endingReplayTrimsOnlyQuietPaddingAndNeverChangesSourceAudio() {
        var window = new SpeechWindow();
        assertEquals(0,window.endingAudio().length);
        for (int i=0;i<88;i++) window.push(tone(500,FRAME),true,false);
        for (int i=0;i<6;i++) window.push(new float[FRAME],false,false);
        float[] soft = new float[FRAME];
        soft[FRAME-1] = .0015f;
        window.push(soft,false,false);
        for (int i=0;i<16;i++) window.push(new float[FRAME],false,false);
        float[] original = window.audio(), ending = window.endingAudio();
        assertEquals(RATE*12/5,ending.length);
        assertEquals(.0015f,ending[ending.length-1-RATE/5],0f);
        Arrays.fill(ending,0f);
        assertArrayEquals(original,window.audio(),0f);
    }

    @Test public void backgroundNeedNotProduceSilenceButShortLowScoresAreNotEnough() {
        var win = new SpeechWindow();
        var talk = tone(400,FRAME);
        for (int i=0;i<220;i++) {
            win.push(talk,true,true);
            assertFalse(win.endpoint(true,i<10));
        }
        for (int i=0;i<48;i++) {
            win.push(talk,true,true);
            assertEquals(i==47,win.endpoint(true,true));
        }
        assertEquals(0,win.trailingMs());
        assertEquals("speaker",win.boundary());
    }

    @Test public void embeddingUsesUngatedSoundButRecognitionKeepsAmplitudeGate() {
        var focus = new SpeechFocus("strong");
        focus.tracking(true);
        var quiet = tone(500,FRAME);
        for(int i=0;i<FRAME;i++) quiet[i]*=.1f;
        focus.apply(quiet);
        assertArrayEquals(new float[FRAME],quiet,0f);
        var comparison = focus.comparison(quiet);
        assertTrue(energy(comparison,comparison)>0);
        focus.tracking(false);
        assertSame(quiet,focus.comparison(quiet));
    }
    private static float[] tone(int hz, int n) {
        float[] block = new float[n];
        for (int j=0;j<n;j++) block[j] = (float)(.1*Math.sin(2*Math.PI*hz*j/RATE));
        return block;
    }
    private static double energy(float[] signal, float[] source) {
        double sum=0;
        for(int i=0;i<source.length;i++) sum+=source[i]*signal[i];
        return sum;
    }

    @Test public void maskFavorsReferenceAndExpiresWithoutNewEvidence() {
        var mask = new SpeakerMask();
        var owner = tone(500,FRAME);
        var bg = tone(2000,FRAME);
        float[] mix = new float[FRAME];
        for(int i=0;i<FRAME;i++) mix[i] = owner[i]+bg[i];
        var stable = mix.clone();
        assertFalse(mask.apply(stable));
        assertArrayEquals(mix,stable,0f);
        mask.learn(tone(500,2*RATE),true);
        mask.learn(tone(2000,2*RATE),false);
        assertTrue(mask.apply(stable));
        assertTrue(mask.hasBackground());
        assertTrue(energy(stable,owner) > energy(mix,owner)*.89);
        assertTrue(energy(stable,bg) < energy(mix,bg)*.75);
        assertEquals(32, mask.processedMs());
        for(int i=1;i<250;i++) assertTrue(mask.apply(mix.clone()));
        assertFalse(mask.hasBackground());
        mask.learn(tone(2000,2*RATE),false);
        mask.clear();
        assertFalse(mask.apply(mix));
    }

    @Test public void continuousVideoCanEndMainSpeechAtAValleyEvenWhenVadNeverCloses() {
        var win = new SpeechWindow();
        for(int i=0;i<120;i++) {
            win.push(tone(500,FRAME),true,true);
            assertFalse(win.endpoint(true,i>=70));
        }
        for(int i=0;i<7;i++) win.push(new float[FRAME],true,true);
        assertEquals(0,win.trailingMs());
        assertFalse(win.endpoint(true,false));
        win.push(new float[FRAME],true,true);
        assertFalse(win.endpoint(true,true));
        win.push(new float[FRAME],true,true);
        assertTrue(win.endpoint(true,true));
        assertEquals("speaker",win.boundary());
        win.reset();
        assertNull(win.boundary());
    }

    @Test public void softBoundaryPreservesSampleCountAndExactOverlap() {
        var win=new SpeechWindow();
        var voice=tone(500,FRAME);
        for(int i=0;i<580;i++) {
            win.push(voice,true,false);
            assertFalse(win.endpoint());
        }
        var soft=tone(500,FRAME);
        for(int i=0;i<FRAME;i++) soft[i]*=.12f;
        for(int i=0;i<5;i++) win.push(soft,true,false);
        assertTrue(win.endpoint());
        assertEquals("valley",win.boundary());
        assertArrayEquals(soft,win.tail(FRAME),0f);
        assertArrayEquals(voice,win.head(FRAME),0f);
        assertEquals(585*FRAME,win.sampleCount());
        win.reset();
        for(int i=0;i<750;i++) win.push(voice,true,true);
        assertTrue(win.endpoint());
        assertEquals("limit",win.boundary());
        assertEquals(RATE*24,win.sampleCount());
    }

    private static SpeakerTurn record(SpeechSpeakerCheck check, int alien, int start) {
        SpeakerTurn turn = new SpeakerTurn();
        for(int j=0;j<180;j++) {
            float[] block=new float[FRAME];
            Arrays.fill(block,j>=start && j<start+alien ? -.12f : .12f);
            int end=turn.append(block);
            if(end==0) continue;
            boolean enroll=!check.hasReference();
            if(!enroll||end==100) check.probe(turn,turn.clip(enroll?0:end-50,end),end,enroll);
        }
        return turn;
    }

    @Test public void continuousPrefixNeedsBothAConfirmedStrangerAndAnAlignedBoundary() {
        var check=new SpeechSpeakerCheck(samples->{
            int alien=0;
            for(float s:samples) if(s<0) alien++;
            if(alien>samples.length*.85) return new float[]{0,1};
            if(alien>samples.length*.5) return new float[]{.5f,.866f};
            return new float[]{1,0};
        });
        check.enableFocus(new SpeakerMask());
        for(int i=0;i<3;i++) assertFalse(check.compare(record(check,0,0),true,750,()->true));
        String text="春天来了，主讲人继续讲话";
        String[] tokens=text.split("");
        float[] times={0,.46f,.9f,1.48f,1.6f,1.9f,2.4f,2.8f,3.2f,3.8f,4.3f,5.32f};
        for(boolean enabled:new boolean[]{true,false}) {
            var t=record(check,55,0);
            assertFalse(check.compare(t,enabled,600,()->true,tokens,times));
            if(enabled) {
                assertEquals(1,t.transitions.size());
                assertEquals(java.util.List.of(new SpeakerTurn.Cut(0,4)),t.align(text,tokens,times));
                assertTrue(t.align("不一样的原稿",tokens,times).isEmpty());
            } else assertTrue(t.islands.isEmpty());
        }
        for(int n:new int[]{0,15,25}) {
            var t=record(check,n,0);
            assertFalse(check.compare(t,true,600,()->true,tokens,times));
            assertTrue(t.transitions.isEmpty());
        }
        var missing=record(check,55,0);
        times[3]=Float.NaN;
        assertFalse(check.compare(missing,true,600,()->true,tokens,times));
        assertTrue(missing.transitions.isEmpty());
        check.release();
    }
}
