package com.huivos.morai;

import java.util.Arrays;
import java.util.function.BiConsumer;

// Used only by an explicitly armed paired test. Capture the sample clock
// before app VAD, near-field filtering and speaker masking discard audio.
final class SpeechSample {
    private static final int LIMIT = 300 * SpeechWindow.RATE * 2;
    private final byte[] chunk = new byte[SpeechWindow.RATE * 2];
    private final BiConsumer<Integer,byte[]> send;
    private int count, sent;
    private boolean truncated;

    SpeechSample(BiConsumer<Integer,byte[]> send) { this.send = send; }
    int bytes() { return sent; }
    boolean truncated() { return truncated; }

    void append(float[] audio, int size) {
        for (int i=0; i<size; i++) {
            if (sent == LIMIT) { truncated = true; break; }
            int value = Math.round(audio[i]*32768);
            chunk[count++] = (byte)value;
            chunk[count++] = (byte)(value >> 8);
            if (count == chunk.length) flush();
        }
    }

    void flush() {
        if (count == 0) return;
        send.accept(sent, count == chunk.length ? chunk : Arrays.copyOf(chunk,count));
        sent += count;
        count = 0;
        Arrays.fill(chunk,(byte)0);
    }
}
