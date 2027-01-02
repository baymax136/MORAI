package com.huivos.morai;

import static com.huivos.morai.SpeechWindow.*;

// Single microphone producer, single recognizer consumer. AudioRecord can
// return a short read even in blocking mode. Capacity is always measured in
// samples, and each decode gets a full VAD frame except at end of input.
final class SpeechInputBuffer {
    static final int CAPACITY = 30 * RATE; // 960 KB, memory only
    private final short[] pcm = new short[CAPACITY];
    private int start, size, peak;
    private boolean ended;

    synchronized boolean offer(short[] input, int count) {
        if (ended || count > pcm.length - size) return false;
        int end = (start + size) % pcm.length;
        int first = Math.min(count, pcm.length - end);
        System.arraycopy(input, 0, pcm, end, first);
        System.arraycopy(input, first, pcm, 0, count - first);
        size += count;
        peak = Math.max(peak, size);
        if (size >= FRAME) notifyAll();
        return true;
    }

    synchronized int read(float[] block) throws InterruptedException {
        while (!ended && size < FRAME) wait();
        int count = Math.min(size, FRAME);
        for (int i = 0; i < count; i++) {
            block[i] = pcm[start] / 32768f;
            if (++start == pcm.length) start = 0;
        }
        size -= count;
        return count;
    }

    synchronized int pendingMs() { return size * 1000 / RATE; }
    synchronized int peakMs() { return peak * 1000 / RATE; }

    synchronized void finish() {
        ended = true;
        notifyAll();
    }
}
