package com.huivos.morai;

// Measure a sustained near-field onset separately from the first VAD hit.
// Neither measurement trims audio or changes where a final segment ends.
final class SpeechCadence {
    private int run;
    private long runStart;
    long sustainedMs=-1, firstInputMs=-1;
    int firstQueueMs, reducedPreviews;

    void observe(float[] block, long startMs) {
        if (sustainedMs>=0 || block.length==0) return;
        double energy=0;
        for (float x:block) energy+=x*x;
        if (energy < block.length*.018*.018) { run=0; return; }
        if (run==0) runStart=startMs;
        run+=block.length;
        // Ignore short bursts (e.g. a tap or handling noise up to 200 ms).
        if (run>=8*SpeechWindow.FRAME) sustainedMs=runStart;
    }

    // Only throttle optional preview extraction, never the model's input or
    // final flush. Keep the first visible result responsive during catch-up.
    boolean preview(long elapsed,int pending,boolean lowPower,boolean first) {
        if (first) return true;
        int interval=pending>=1000 ? 500 : pending>=480 ? 288 : pending>=224 || lowPower ? 160 : 64;
        if (elapsed>=interval) return true;
        if (pending>=224) reducedPreviews++;
        return false;
    }
}
