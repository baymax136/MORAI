package com.huivos.morai;

import static org.junit.Assert.*;
import org.junit.Test;
import java.util.Arrays;

public class SpeechCadenceTest {
    @Test public void isolatedNoiseDoesNotMoveTheSustainedClock() {
        var cadence=new SpeechCadence();
        float[] block=new float[SpeechWindow.FRAME];
        Arrays.fill(block,.04f);
        for (int i=0;i<6;i++) cadence.observe(block,640+i*32);
        cadence.observe(new float[block.length],832);
        for (int i=0;i<8;i++) cadence.observe(block,1760+i*32);
        assertEquals(1760,cadence.sustainedMs);
        assertTrue(cadence.preview(0,2000,true,true));
        assertFalse(cadence.preview(180,530,false,false));
        assertTrue(cadence.preview(288,530,false,false));
        assertFalse(cadence.preview(128,0,true,false));
        assertTrue(cadence.preview(64,0,false,false));
        assertEquals(1,cadence.reducedPreviews);
    }
}
