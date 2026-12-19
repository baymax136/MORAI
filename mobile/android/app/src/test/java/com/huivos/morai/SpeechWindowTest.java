package com.huivos.morai;

import static org.junit.Assert.*;
import static com.huivos.morai.SpeechWindow.*;
import java.util.Arrays;
import java.util.HashSet;
import org.junit.Test;

public class SpeechWindowTest {
    private final float[] silence = new float[FRAME];
    private float[] tone(float level) {
        float[] samples = new float[FRAME];
        Arrays.fill(samples, level);
        return samples;
    }

    @Test public void delayedVadPreservesFirstSyllableAndRealGap() {
        SpeechWindow win = new SpeechWindow();
        for (int i = 0; i < 50; i++) assertNull(win.push(silence, false, true));
        win.push(tone(.008f), false, true);
        float[] lead = win.push(tone(.015f), true, true);
        assertEquals(LEAD + FRAME, lead.length);
        assertEquals(.008f, lead[LEAD - 1], .0001f);
        for (int i = 0; i < 23; i++) win.push(silence, false, true);
        assertFalse(win.endpoint());
        win.push(silence, false, true);
        assertTrue(win.endpoint());
        win.reset();
        for (int i = 0; i < 30; i++) win.push(silence, false, false);
        win.push(tone(.03f), false, false);
        assertEquals((24 + 30) * 32, win.gapMs());
        assertFalse(win.endpoint());
    }

    @Test public void continuousSpeechBoundedWithoutDroppingFrames() {
        SpeechWindow win = new SpeechWindow();
        int frames = 0, segments = 0;
        float[] voice = tone(.1f);
        for (int i = 0; i < 4000; i++) {
            win.push(voice, false, false);
            if (win.endpoint()) {
                assertTrue(win.audio().length <= 24 * RATE + FRAME);
                frames += win.audio().length / FRAME;
                segments++;
                win.reset();
            }
        }
        assertTrue(segments >= 5);
        assertEquals(4000, frames + win.audio().length / FRAME);
    }

    @Test public void pairedLongSentenceNeedsBothQuietAndVoicePause() {
        SpeechWindow win = new SpeechWindow();
        for (int i=0;i<260;i++) {
            win.push(tone(.04f),false,false);
            assertFalse(win.endpoint(false,false,true));
        }
        for (int i=0;i<8;i++) {
            win.push(silence,false,false);
            assertFalse(win.endpoint(false,false,true));
        }
        win.push(silence,false,false);
        assertFalse(win.endpoint());
        assertTrue(win.endpoint(false,false,true));
        assertEquals("valley",win.boundary());
        assertEquals(269*FRAME,win.sampleCount());
    }

    @Test public void noSplitOnShortThinkingPause() {
        SpeechWindow win = new SpeechWindow();
        win.push(tone(.02f), false, false);
        for (int i = 0; i < 20; i++) win.push(silence, false, false);
        assertFalse(win.endpoint());
        win.push(tone(.02f), false, false);
        assertEquals(0, win.trailingMs());
    }

    @Test public void speakerFilterUsesShorterGapOnlyAfterSubstantialSpeech() {
        SpeechWindow win = new SpeechWindow();
        for (int i = 0; i < 50; i++) win.push(tone(.05f), false, false);
        for (int i = 0; i < 16; i++) win.push(silence, false, false);
        assertTrue(win.endpoint(true));
        assertFalse(win.endpoint(false));
        win.reset();
        win.push(tone(.05f), false, false);
        assertEquals(512, win.gapMs());
        for (int i = 0; i < 16; i++) win.push(silence, false, false);
        assertFalse(win.endpoint(true));
    }

    @Test public void onlyKnownVersionedAndHashedModels() {
        var names = new HashSet<String>();
        for (var pack : SpeechModels.ALL) {
            assertTrue(names.add(pack.id()));
            for (var file : pack.files()) {
                assertTrue(file.name(), file.name().matches("[a-z0-9][a-z0-9._-]+"));
                assertTrue(file.sha().matches("[0-9a-f]{64}"));
                assertTrue(file.bytes() > 0);
                for (String url : pack.urls(file)) {
                    assertTrue(url.startsWith("https://"));
                    assertFalse(url.contains("/main/"));
                }
            }
        }
        assertEquals(9, names.size());
        assertTrue(names.contains("morai-lite"));
        for (var file : SpeechModels.LITE.files()) assertEquals(0, SpeechModels.LITE.urls(file).length);
        assertTrue(names.contains("speaker"));
        assertTrue(names.contains("xasr160") && names.contains("xasr480"));
    }
}
