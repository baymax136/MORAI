package com.huivos.morai;

import static org.junit.Assert.assertEquals;

import android.speech.tts.TextToSpeech;
import java.util.Locale;
import java.util.Set;
import org.junit.Test;

public class NativeSpeechBridgeTest {
    @Test
    public void ranksInstalledSimplifiedChineseFirst() {
        assertEquals(2, NativeSpeechBridge.voicePriority(Locale.CHINA, false, Set.of()));
        assertEquals(2, NativeSpeechBridge.voicePriority(Locale.forLanguageTag("cmn-Hans"), false, Set.of()));
        assertEquals(1, NativeSpeechBridge.voicePriority(Locale.TAIWAN, false, Set.of()));
    }

    @Test
    public void rejectsNetworkVoicesMissingDataAndOtherLanguages() {
        assertEquals(0, NativeSpeechBridge.voicePriority(Locale.CHINA, true, Set.of()));
        assertEquals(0, NativeSpeechBridge.voicePriority(Locale.CHINA, false,
            Set.of(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED)));
        assertEquals(0, NativeSpeechBridge.voicePriority(Locale.US, false, Set.of()));
    }
}
