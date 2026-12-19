package com.huivos.morai;

import static com.huivos.morai.SpeechWindow.*;
import static org.junit.Assert.*;
import java.util.Arrays;
import org.junit.Test;

public class SpeechFocusTest {
    private static float[] tone(double amplitude) {
        float[] frame = new float[FRAME];
        for (int i = 0; i < FRAME; i++) frame[i] = (float) (amplitude * Math.sin(2 * Math.PI * 500 * i / RATE));
        return frame;
    }

    private static double rms(float[] frame) {
        double power = 0;
        for (float sample : frame) power += sample * sample;
        return Math.sqrt(power / frame.length);
    }

    @Test public void liteProtectsAQuietTailWithoutLettingItStartAnotherSentence() {
        SpeechFocus focus = new SpeechFocus("strong", true);
        focus.apply(tone(.25));
        float[] soft = null;
        for (int i = 0; i < 18; i++) {
            soft = tone(.057);
            focus.apply(soft);
        }
        assertTrue(rms(soft) > .025);
        for (int i = 0; i < 22; i++) focus.apply(new float[FRAME]);
        soft = tone(.057);
        focus.apply(soft);
        assertFalse(focus.nearSpeech());
        assertTrue(rms(soft) < .001);
    }

    @Test public void standardAndUnknownModesBypassProcessing() {
        for (String mode : new String[] { "standard", "unknown", null }) {
            SpeechFocus focus = new SpeechFocus(mode);
            assertEquals("standard", focus.mode);
            float[] block = tone(.012);
            focus.apply(block);
            assertArrayEquals(tone(.012), block, 0f);
        }
    }

    @Test public void strengthIsPerRecordingAndAdaptsToNearbyVolume() {
        float[] soft = tone(.022);
        new SpeechFocus("near").apply(soft);
        assertTrue(rms(soft) > .012);
        soft = tone(.022);
        new SpeechFocus("strong").apply(soft);
        assertEquals(0, rms(soft), 0);

        SpeechFocus focus = new SpeechFocus("strong");
        focus.apply(tone(.26));
        float[] middle = null;
        for (int i = 0; i < 24; i++) {
            middle = tone(.055);
            focus.apply(middle);
            if (i == 8) assertTrue("soft syllable within ongoing speech", rms(middle) > .03);
        }
        assertTrue("background alone cannot renew speech protection", rms(middle) < .001);
        middle = tone(.055);
        new SpeechFocus("strong").apply(middle);
        assertTrue(rms(middle) > .03);
    }

    @Test public void aSoftSoundAfterSilenceDoesNotReopenTheGate() {
        SpeechFocus focus = new SpeechFocus("strong");
        focus.apply(tone(.26));
        for (int i = 0; i < 18; i++) focus.apply(new float[FRAME]);
        float[] soft = tone(.055);
        focus.apply(soft);
        assertTrue(rms(soft) < .001);
        float[] resume = tone(.14);
        focus.apply(resume);
        assertTrue(rms(resume) > .08);
    }

    @Test public void protectQuietEndingWithoutExtendingTheEndpoint() {
        SpeechFocus focus = new SpeechFocus("strong");
        for (int i = 0; i < 10; i++) focus.apply(tone(.18));
        float[] tail = null;
        for (int i = 0; i < 8; i++) {
            tail = tone(.018);
            focus.apply(tail);
        }
        assertTrue(rms(tail) > .009);
        assertFalse(focus.nearSpeech());
        for (int i = 0; i < 9; i++) {
            tail = tone(.018);
            focus.apply(tail);
        }
        assertTrue(rms(tail) < .001);
        assertTrue(SpeechWindow.checkEnding("自然衔接后面的文。"));
        assertTrue(SpeechWindow.checkEnding("不要执行任何操。"));
        assertFalse(SpeechWindow.checkEnding("不要执行任何操作。"));
        assertFalse(SpeechWindow.checkEnding("设置为 28080。"));
    }

    @Test public void quietBackgroundDoesNotFillThinkingPauses() {
        for (int pause : new int[] { 94, 188 }) { // about 3 and 6 seconds
            for (String mode : new String[] { "standard", "strong" }) {
                SpeechFocus focus = new SpeechFocus(mode);
                SpeechWindow window = new SpeechWindow();
                int splits = 0;
                for (int i = 0; i <= pause + 20; i++) {
                    boolean speaking = i < 20 || i == pause + 20;
                    float[] block = tone(speaking ? .09 : .022);
                    focus.apply(block);
                    window.push(block, false, false);
                    if (window.endpoint()) {
                        splits++;
                        window.reset();
                    }
                }
                assertTrue(window.active());
                if (mode.equals("standard")) {
                    assertEquals(0, splits);
                } else {
                    assertEquals(1, splits);
                    assertTrue(window.gapMs() >= pause * 32 - 320);
                    assertTrue(window.gapMs() <= pause * 32);
                }
            }
        }
    }

    @Test public void streamingAndWholeSegmentKeepTheSameOnsetAndShortTail() {
        SpeechFocus focus = new SpeechFocus("strong");
        SpeechWindow window = new SpeechWindow();
        float[] start = tone(.14);
        Arrays.fill(start, 0, 128, 0);
        focus.apply(start);
        assertTrue(Math.abs(start[136]) > .1);
        float[] live = window.push(start, false, true);
        assertArrayEquals(start, live, 0f);
        float[] tail = Arrays.copyOf(tone(.021), 137);
        focus.apply(tail);
        assertTrue(Math.abs(tail[136]) > .015);
        assertArrayEquals(tail, window.push(tail, true, true), 0f);
        float[] complete = window.audio();
        assertEquals(FRAME + 137, complete.length);
        assertArrayEquals(live, Arrays.copyOf(complete, FRAME), 0f);
        assertArrayEquals(tail, Arrays.copyOfRange(complete, FRAME, complete.length), 0f);
    }

    @Test public void lingeringNeuralDetectionCannotEraseTheGapAfterGateCloses() {
        SpeechFocus focus = new SpeechFocus("strong");
        SpeechWindow window = new SpeechWindow();
        int splits = 0;
        for (int i = 0; i <= 115; i++) {
            float[] block = tone(i < 20 || i == 115 ? .25 : .045);
            focus.apply(block);
            window.push(block, true, true, focus.nearSpeech());
            if (window.endpoint()) {
                splits++;
                window.reset();
            }
        }
        assertEquals(1, splits);
        assertTrue(window.gapMs() > 2400);
        assertTrue(window.active());
        assertTrue(new SpeechFocus("standard").nearSpeech());
        assertTrue(new SpeechFocus("near").nearSpeech());
    }

    @Test public void afterGenuineSilenceTheSpeakerCanResumeMoreQuietly() {
        SpeechFocus focus = new SpeechFocus("strong");
        focus.apply(tone(.3));
        for (int i = 0; i < 94; i++) focus.apply(new float[FRAME]);
        float[] resumed = tone(.06);
        focus.apply(resumed);
        assertTrue(focus.nearSpeech());
        assertTrue(rms(resumed) > .035);
    }

    @Test public void fullScaleTransitionsNeverWrapPcm16() {
        SpeechFocus focus = new SpeechFocus("strong");
        float[] frame = new float[FRAME];
        for (int i = 0; i < FRAME; i++) frame[i] = i % 128 < 64 ? -1 : 32767f / 32768;
        focus.apply(frame);
        for (float sample : frame) {
            int pcm = Math.round(sample * 32768);
            assertEquals(pcm, (short) pcm);
        }
    }
}
