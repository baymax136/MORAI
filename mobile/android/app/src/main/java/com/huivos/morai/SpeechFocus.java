package com.huivos.morai;

import static com.huivos.morai.SpeechWindow.FRAME;
import static com.huivos.morai.SpeechWindow.RATE;

// One gate per recording, independent of the cached recognizer. Use the
// web gate's base thresholds (public/voice-focus.js) at 16 kHz.
final class SpeechFocus {
    private static final int STEP = RATE * 8 / 1000;
    private static final double HIGH_PASS = Math.exp(-2 * Math.PI * 100 / RATE);
    private static final double ATTACK = 1 - Math.exp(-1 / (.002 * RATE));
    private static final double RELEASE = 1 - Math.exp(-1 / (.038 * RATE));
    final String mode;
    private final boolean strong;
    private final boolean preserveTail;
    private int tailAllowance;
    private final boolean[] open = new boolean[FRAME / STEP];
    private double lastInput, filtered, peak, gain, nearbyPeak;
    private int hold, speechWindows, quietWindows, inactive, startupWindows, rising;
    private int nearRun, releaseWindows, softRun;
    private boolean opened, tracked;
    private float[] analysis;
    private int length;

    SpeechFocus(String requested) { this(requested, false); }

    SpeechFocus(String requested, boolean lite) {
        preserveTail = lite && "strong".equals(requested);
        strong = "strong".equals(requested);
        mode = strong || "near".equals(requested) ? requested : "standard";
    }

    // A neural detector can remain positive after the gate has closed.
    // Keep its judgment only while there is recent near-field evidence.
    boolean nearSpeech() { return !strong || hold > 0; }

    // Once a separate speaker check is available a single loud vowel
    // must not lock out the owner's lower-energy consonants for seconds.
    void tracking(boolean value) {
        tracked = value && strong;
        if (tracked && analysis == null) analysis = new float[FRAME];
    }

    // Compare the high-passed microphone, before the amplitude gate clips
    // quieter vowels. The lead-in stays exactly aligned with the ASR clock.
    float[] comparison(float[] samples) {
        if (!tracked || length == 0 || samples.length < length) return samples;
        if (samples.length == FRAME && length == FRAME) return analysis;
        float[] copy = samples.clone();
        System.arraycopy(analysis,0,copy,samples.length-length,length);
        return copy;
    }

    // Process the current 32 ms frame (or its short final tail) in place.
    // Keep quiet samples on the same clock for VAD and paragraph gaps.
    void apply(float[] block) {
        if ("standard".equals(mode)) return;
        int windows = (block.length + STEP - 1) / STEP;
        for (int w = 0; w < windows; w++) {
            int start = w * STEP, end = Math.min(start + STEP, block.length);
            double power = 0;
            for (int i = start; i < end; i++) {
                double input = block[i];
                filtered = HIGH_PASS * (filtered + input - lastInput);
                lastInput = input;
                block[i] = (float) filtered;
                power += filtered * filtered;
            }
            double level = Math.sqrt(power / (end - start));
            peak = Math.max(level, peak * .998);
            // Allow the next phrase to start more quietly after a genuine
            // silence. Do not lower the threshold while other voices continue.
            if (strong) {
                quietWindows = level < .004 ? quietWindows + 1 : 0;
                if (quietWindows >= 100 || (inactive >= 160 && quietWindows >= 20)) {
                    nearbyPeak = Math.min(nearbyPeak, .08);
                    peak = Math.min(peak, .08);
                }
            }
            // Accept a sustained soft initial syllable without allowing a
            // single quiet transient to establish the speaker or reopen a pause.
            rising = level >= .020 ? rising + 1 : 0;
            boolean firstWord = !opened && startupWindows++ < 125;
            double floor = strong ? (firstWord && rising >= 3 ? .020 : .025) : .011;
            double threshold = Math.max(floor, Math.min(.10, peak * (strong ? .34 : .19)));
            if (strong) {
                // Remember the nearby voice across thinking pauses. A quiet
                // background should not become the new foreground within 3 s.
                nearbyPeak = Math.max(Math.min(.25, level), nearbyPeak * .9995);
                if (hold == 0) threshold = Math.max(threshold, nearbyPeak * .36);
                if (tracked) threshold = Math.min(threshold, hold > 0 ? .045 : .058);
            }
            // Protect softer syllables for 384 ms after nearby speech. Only
            // a full-strength onset can renew this allowance during a pause.
            if (level >= threshold) speechWindows = 48;
            else if (speechWindows > 0) speechWindows--;
            if (speechWindows > 0 && level >= Math.max(strong ? .018 : floor, threshold * .5)) hold = strong ? 16 : 24;
            else if (hold > 0) hold--;
            // The compact transducer has no second pass to recover clipped
            // endings. A weak syllable can only extend an existing phrase
            // for a bounded time. Silence closes this allowance early.
            if (preserveTail) {
                if (level >= threshold) tailAllowance = 135;
                else if (tailAllowance > 0) {
                    tailAllowance--;
                    if (quietWindows >= 24) tailAllowance = 0;
                    else if (level >= Math.max(.017, Math.min(.056, peak * .24))) hold = 32;
                }
            }
            // Preserve a quiet final consonant/vowel in the existing endpoint
            // padding. It cannot renew the gate, start speech or delay a pause.
            nearRun = level >= threshold ? nearRun + 1 : 0;
            softRun = level >= .009 ? softRun + 1 : 0;
            if (strong && nearRun >= 4) releaseWindows = 30;
            else if (releaseWindows > 0) releaseWindows--;
            if (quietWindows >= 12) releaseWindows = 0;
            open[w] = hold > 0 || releaseWindows > 0 && softRun >= 2;
            opened |= open[w];
            inactive = hold > 0 ? 0 : inactive + 1;
        }
        if (tracked) {
            length = block.length;
            System.arraycopy(block,0,analysis,0,length);
        }
        for (int w = 0; w < windows; w++) {
            // Anticipate a rising syllable within the frame, without delaying
            // delivery or leaving buffered samples behind when recording stops.
            boolean active = open[w] || (w + 1 < windows && open[w + 1]);
            int end = Math.min((w + 1) * STEP, block.length);
            for (int i = w * STEP; i < end; i++) {
                gain += active ? (1 - gain) * ATTACK : -gain * RELEASE;
                // High-pass transients must not wrap when encoded as PCM16.
                block[i] = (float) Math.max(-1, Math.min(32767.0 / 32768, block[i] * gain));
            }
        }
    }
}
