package com.huivos.morai;

import static com.huivos.morai.SpeechWindow.*;
import static org.junit.Assert.*;
import java.util.Arrays;
import org.junit.Test;

public class SpeechSpeakerCheckTest {
    @Test public void optionalModelIsSeparateAndUsesVerifiedRelease() {
        SpeechModels.Pack pack = SpeechModels.SPEAKER;
        assertFalse(SpeechModels.archived(pack));
        assertTrue(pack.urls(pack.files()[0])[0].contains("/speaker-recongition-models/"));
        assertEquals(28281165L, pack.bytes());
    }

    // Simulate the native microphone in exact 32 ms chunks.
    private static SpeakerTurn scan(SpeechSpeakerCheck check, float[] pcm) {
        var turn = new SpeakerTurn();
        for (int i = 0; i + FRAME <= pcm.length; i += FRAME) {
            int end = turn.append(Arrays.copyOfRange(pcm, i, i + FRAME));
            if (end == 0) continue;
            boolean first = !check.hasReference();
            if (!first || end == 100)
                check.probe(turn, turn.clip(first ? 0 : end - SpeakerTurn.WIDTH, end), end, first);
        }
        return turn;
    }

    private static boolean analyze(SpeechSpeakerCheck check, float[] pcm, boolean filter, int gap) {
        return check.compare(scan(check, pcm), filter, gap, () -> true);
    }

    @Test public void rejectsSilenceAndShortSnippetsAndBoundsCost() {
        var check = speaker();
        assertFalse(analyze(check, new float[8 * RATE], true, 700));
        assertFalse(analyze(check, speech(39, .1f), true, 700));
        assertEquals(2, check.tooShort());
        assertFalse(analyze(check, speech(90, .3f), true, 0));
        assertFalse(analyze(check, speech(750, .3f), true, 1000));
        assertTrue("steady speech needs fewer than the original 29 checks", check.windows() >= 20 && check.windows() < 29);
    }

    private static float[] speech(int frames, float n) {
        float[] data = new float[frames * FRAME];
        Arrays.fill(data, n);
        return data;
    }

    private static SpeechSpeakerCheck speaker() {
        return new SpeechSpeakerCheck(pcm -> pcm[0] > .2f ? new float[]{1,0} : new float[]{0,1});
    }

    @Test public void shortIsolatedVoiceRequiresAgreementAndOptIn() {
        SpeechSpeakerCheck check = speaker();
        assertFalse(analyze(check, speech(90, .3f), true, 0));
        assertFalse(analyze(check, speech(39, .1f), true, 1200));
        assertEquals(1, check.tooShort());
        assertFalse(analyze(check, speech(50, .1f), false, 1200));
        assertFalse(analyze(check, speech(50, .1f), true, 500));
        assertFalse(analyze(check, speech(50, .3f), true, 800));
        assertTrue(check.windows() >= 6);
        assertTrue(analyze(check, speech(50, .1f), true, 512));
        assertEquals(4, check.compared());
        assertEquals(3, check.changes());
        assertTrue(analyze(check, speech(43, .1f), true, 1200));
        assertFalse(analyze(check, speech(43, .1f), true, 512));
    }

    @Test public void briefWholeTurnNeedsSilenceOnBothSidesAndStrongAgreement() {
        var check = speaker();
        assertFalse(analyze(check, speech(90, .3f), true, 0));
        float[] shortClip = Arrays.copyOf(speech(38, .1f), (38 + 24) * FRAME);
        assertFalse(analyze(check, shortClip, true, 512));
        assertFalse(analyze(check, Arrays.copyOf(shortClip, (38 + 23) * FRAME), true, 768));
        assertFalse(analyze(check, shortClip, false, 768));
        assertTrue(analyze(check, shortClip, true, 768));
        assertFalse(analyze(check, Arrays.copyOf(speech(35, .1f), 65 * FRAME), true, 768));
        assertFalse(analyze(check, Arrays.copyOf(speech(38, .3f), 62 * FRAME), true, 768));
    }

    @Test public void briefInsertNeedsBothInternalPausesAndMainVoiceElsewhere() {
        var check = speaker();
        assertFalse(analyze(check, speech(90, .3f), true, 0));
        for (int pause : new int[]{7, 8}) {
            float[] audio = speech(238 + pause * 2, .3f);
            Arrays.fill(audio, 100 * FRAME, (138 + pause * 2) * FRAME, 0);
            Arrays.fill(audio, (100 + pause) * FRAME, (138 + pause) * FRAME, .1f);
            var turn = scan(check, audio);
            assertFalse(check.compare(turn, true, 0, () -> true));
            assertEquals(pause >= 8 ? 1 : 0, turn.islands.size());
            if (pause == 8) assertEquals(new SpeakerTurn.Interval(100, 138), turn.islands.get(0));
        }
    }

    @Test public void learnsOnlyCleanReferencesAndWipesThemAfterUse() {
        var check = new SpeechSpeakerCheck(pcm -> pcm[0] > .25f ? new float[]{1,0,0} :
            pcm[0] > .15f ? new float[]{.8f,.6f,0} : new float[]{0,0,1});
        analyze(check, speech(90,.3f), true, 0);
        assertFalse(analyze(check, speech(90,.2f), true, 700));
        assertEquals(2, check.references());
        assertTrue(analyze(check, speech(90,.1f), true, 1600));
        assertEquals(2, check.references());
        assertTrue(check.accept(new float[]{.48f,.877f,0}) > .55);
        check.release();
        assertEquals(0, check.references());
    }

    @Test public void quietOwnerAndStrongLocalContrastAllowOnlyTheBoundedInsert() {
        var check = new SpeechSpeakerCheck(pcm -> pcm[0] > .25f ? new float[]{1,0,0} :
            pcm[0] > .15f ? new float[]{.624f,.7814f,0} : new float[]{0,0,1});
        analyze(check, speech(90,.3f), true, 0);
        float[] pcm = speech(235,.2f);
        Arrays.fill(pcm, 75*FRAME, 160*FRAME, 0);
        Arrays.fill(pcm, 85*FRAME, 150*FRAME, .1f);
        var t = scan(check, pcm);
        assertFalse(check.compare(t,true,1200,()->true));
        assertEquals(java.util.List.of(new SpeakerTurn.Interval(75,140)), t.islands);
        assertTrue(t.dense > 0);
        assertEquals(1,check.references());
        assertEquals(java.util.List.of(new SpeakerTurn.Cut(2,5)),t.align("我，旁人话。说",
            new String[]{"我","旁","人","话","说"},new float[]{0,2.8f,3.35f,4.55f,7.45f}));
    }

    @Test public void mainVoiceReturningInMiddleOrTailVetoesWholeRemoval() {
        for (int start : new int[]{60, 150}) {
            SpeechSpeakerCheck check = speaker();
            analyze(check, speech(90, .3f), true, 0);
            float[] data = speech(210, .1f);
            Arrays.fill(data, start * FRAME, (start + 48) * FRAME, .3f);
            var turn = scan(check, data);
            assertFalse(check.compare(turn, true, 900, () -> true));
            assertEquals(1, check.mixed());
            assertTrue(check.windows() >= 7);
            assertTrue(turn.islands.isEmpty());
        }
    }

    @Test public void lateInsertionAfterFourSecondsCanBeIsolatedWithoutRemovingTheRest() {
        var check = speaker();
        analyze(check, speech(90, .3f), true, 0);
        float[] data = speech(385, .3f);
        Arrays.fill(data, 150 * FRAME, 160 * FRAME, 0);
        Arrays.fill(data, 160 * FRAME, 235 * FRAME, .1f);
        Arrays.fill(data, 235 * FRAME, 245 * FRAME, 0);
        var turn = scan(check, data);
        assertTrue(check.windows() > 10);
        assertFalse(check.compare(turn, true, 0, () -> true));
        assertEquals(1, turn.islands.size());
        assertEquals(1, check.changes());
        String[] tokens = {"接", "着", "旁", "人", "话", "说"};
        float[] times = {0, 4, 5.2f, 6.4f, 7.2f, 12.2f};
        var cuts = turn.align("接着旁人话说", tokens, times);
        assertEquals(java.util.List.of(new SpeakerTurn.Cut(2, 5)), cuts);
        assertEquals(cuts, turn.align("接着旁人话说", tokens, new float[]{.6f, 4.6f, 5.8f, 7f, 7.8f, 12.8f}));
        assertTrue(turn.align("接着原话说", tokens, times).isEmpty());
        assertTrue(turn.align("接着旁人话说", tokens, new float[]{0, 5.1f, 5.2f, 6.4f, 7.2f, 12.2f}).isEmpty());
        assertTrue(turn.align("接着旁人话说", tokens, new float[0]).isEmpty());
        var report = scan(check, data);
        assertFalse(check.compare(report, false, 0, () -> true));
        assertTrue(report.islands.isEmpty());
        assertEquals("notice", report.reason);
    }

    @Test public void uncertainIntervalsAndAbortedScansArePreserved() {
        var check = speaker();
        analyze(check, speech(90, .3f), true, 0);
        var missing = new SpeakerTurn();
        missing.append(speech(180, .1f));
        assertFalse(check.compare(missing, true, 700, () -> true));
        assertTrue(missing.incomplete);
        assertFalse(check.compare(scan(check, speech(55, .1f)), true, 800, () -> false));
    }

    @Test public void weakReferenceNeedsConfirmationAndLongTurnsStayIntact() {
        SpeechSpeakerCheck check = speaker();
        assertEquals("missing", check.referenceState());
        analyze(check, speech(50, .3f), true, 0);
        assertEquals("short", check.referenceState());
        assertFalse(analyze(check, speech(60, .1f), true, 900));
        assertFalse(analyze(check, speech(100, .3f), true, 900));
        assertEquals("ready", check.referenceState());
        assertFalse(analyze(check, speech(282, .1f), true, 900));
        assertTrue(analyze(check, speech(281, .1f), true, 900));
        assertTrue(check.windows() > 14);
    }

    @Test public void failedComparisonCannotPromoteOrDemoteTheReference() {
        for (int frames : new int[] {50, 90}) {
            var check = new SpeechSpeakerCheck(samples -> samples[0] > .2f ? new float[]{1, 0} : null);
            assertFalse(analyze(check, speech(frames, .3f), true, 0));
            var invalid = scan(check, speech(frames == 50 ? 90 : 50, .1f));
            assertFalse(check.compare(invalid, true, 900, () -> true));
            assertEquals("invalid", invalid.reason);
            assertEquals(frames == 50 ? "short" : "ready", check.referenceState());
            assertEquals(0, check.changes());
        }
    }

    @Test public void invalidWindowCannotAuthorizeRemoval() {
        int[] index = {0};
        var check = new SpeechSpeakerCheck(samples -> switch (index[0]++) {
            case 0 -> new float[]{1, 0};
            case 1, 2 -> new float[]{0, 1};
            default -> new float[]{Float.NaN, 0};
        });
        analyze(check, speech(90, .3f), true, 0);
        assertFalse(analyze(check, speech(50, .1f), true, 1200));
    }

    @Test public void filteringRequiresTwoLowScoresAndAgreement() {
        assertTrue(SpeechSpeakerCheck.consistent(.44, .39, .92));
        assertFalse(SpeechSpeakerCheck.consistent(.52, .45, .88));
        assertFalse(SpeechSpeakerCheck.consistent(.44, .87, .80));
        assertFalse(SpeechSpeakerCheck.consistent(.40, .48, .62));
        assertFalse(SpeechSpeakerCheck.consistent(Double.NaN, .42, .96));
    }

    @Test public void onlyCountsComparableTurnsAndKeepsNoCrossSessionReference() {
        SpeechSpeakerCheck speaker = new SpeechSpeakerCheck("unused");
        speaker.accept(new float[]{0, 0});
        speaker.accept(new float[]{1, 0});
        speaker.accept(new float[]{Float.NaN, 0});
        speaker.accept(new float[]{1});
        assertEquals(0, speaker.compared());
        speaker.accept(new float[]{.5f, 0});
        speaker.accept(new float[]{0, .6f});
        assertEquals(2, speaker.compared());
        assertEquals(1, speaker.changes());
        speaker.release();
        speaker.accept(new float[]{0, .6f});
        assertEquals(2, speaker.compared());
        assertEquals(1, speaker.changes());
    }
}
