package com.huivos.morai;

import static org.junit.Assert.*;
import java.io.ByteArrayOutputStream;
import org.junit.Test;

public class SpeechSampleTest {
    @Test public void capturesUnfilteredSamplesIncludingSilenceAndPartialTail() {
        var pcm = new ByteArrayOutputStream();
        var sample = new SpeechSample((at,bytes) -> {
            assertEquals(pcm.size(),(int)at);
            pcm.write(bytes,0,bytes.length);
        });
        sample.append(new float[]{-1f,32767/32768f},2);
        sample.append(new float[16000],16000);
        sample.append(new float[]{1/32768f,-1/32768f,.25f},2);
        sample.flush();
        sample.flush();
        assertEquals(32008,sample.bytes());
        assertFalse(sample.truncated());
        byte[] bytes = pcm.toByteArray();
        assertArrayEquals(new byte[]{0,-128,-1,127},java.util.Arrays.copyOf(bytes,4));
        assertArrayEquals(new byte[]{1,0,-1,-1},java.util.Arrays.copyOfRange(bytes,32004,32008));
    }

    @Test public void sampleStopsAtFiveMinutesWithoutAffectingLiveAudio() {
        int[] packets = {0};
        var sample = new SpeechSample((at,data) -> packets[0]++);
        float[] audio = new float[16000];
        audio[10] = .125f;
        for (int i=0;i<300;i++) sample.append(audio,audio.length);
        assertFalse(sample.truncated());
        sample.append(audio,1);
        sample.flush();
        assertTrue(sample.truncated());
        assertEquals(300,packets[0]);
        assertEquals(9600000,sample.bytes());
        assertEquals(.125f,audio[10],0f);
    }
}
