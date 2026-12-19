package com.huivos.morai;

import java.util.Arrays;

// A short-time, speaker-conditioned spectral mask. CAM++ labels windows on
// the worker, never individual words. Retain energy statistics only. Use
// unmasked audio for all subsequent comparisons to avoid a feedback loop.
final class SpeakerMask {
    private static final int N = 128, HOP = N / 2;
    private static final float[][] BASIS = new float[N][N];
    static {
        for (int k = 0; k < N; k++) {
            double scale = Math.sqrt((k == 0 ? 1.0 : 2.0) / N);
            for (int j = 0; j < N; j++) {
                double phase = Math.PI * (j + .5) / N;
                BASIS[k][j] = (float) (scale * Math.sin(phase) * Math.cos(phase * k));
            }
        }
    }

    private volatile float[] owner, background;
    private final float[] band = new float[N], slow = new float[N], output = new float[SpeechWindow.FRAME];
    private float[] last;
    private int lifetime, processed;

    // Only the worker calls learn(). Publish a complete immutable profile.
    void learn(float[] pcm, boolean primary) {
        if (pcm.length < SpeechWindow.RATE) return;
        float[] profile = new float[N];
        int count = 0;
        for (int offset = 0; offset + N <= pcm.length; offset += N * 3) {
            for (int k = 0; k < N; k++) {
                float v = 0;
                for (int j = 0; j < N; j++) v += pcm[offset+j] * BASIS[k][j];
                profile[k] += v * v;
            }
            count++;
        }
        float energy = 0;
        for (int k = 0; k < N; k++) {
            profile[k] /= count;
            energy += profile[k];
        }
        if (!(energy > .001f) || !Float.isFinite(energy)) return;
        if (primary) owner = profile;
        else background = profile;
    }

    // Bound attenuation even in a band dominated by the video. The lapped
    // sine windows sum to unity at an unmodified gain, including block edges.
    boolean apply(float[] pcm) {
        float[] noise = background, target = owner;
        if (target == null) return false;
        if (last != noise) {
            last = noise;
            lifetime = 8 * SpeechWindow.RATE;
        }
        if (lifetime <= 0) noise = null;
        lifetime = Math.max(0,lifetime-pcm.length);
        for (int offset = 0; offset < pcm.length; offset += output.length) {
            int size = Math.min(output.length, pcm.length - offset);
            Arrays.fill(output, 0f);
            for (int base = -HOP; base < size; base += HOP) {
                int from = Math.max(0, -base), to = Math.min(N, size - base);
                for (int k = 0; k < N; k++) {
                    float v = 0;
                    float[] basis = BASIS[k];
                    for (int j = from; j < to; j++) v += pcm[offset + base + j] * basis[j];
                    float power = v*v;
                    // Track persistent energy over roughly a third of a
                    // second. Discount it most in bands weak in the original
                    // voice. A confirmed foreign voice supplies extra evidence.
                    slow[k] += (power - slow[k]) * .012f;
                    float bed = 8f * slow[k] * slow[k] / (slow[k] + 2 * target[k] + 1e-9f);
                    float estimate = bed + (noise == null ? 0 : 2.5f * noise[k]);
                    float signal = power + .10f * target[k] + 1e-9f;
                    float match = 2f * target[k] / (target[k] + slow[k] + 1e-8f);
                    band[k] = v * (.20f + .80f * (signal / (signal + estimate)) * Math.min(1f,match));
                }
                for (int k = 0; k < N; k++) {
                    float[] basis = BASIS[k];
                    for (int j = from; j < to; j++) output[base+j] += band[k] * basis[j];
                }
            }
            for (int j = 0; j < size; j++)
                pcm[offset+j] = Math.max(-1, Math.min(32767f/32768, output[j]));
        }
        processed += pcm.length;
        return true;
    }

    int processedMs() { return processed / (SpeechWindow.RATE / 1000); }
    boolean hasBackground() { return lifetime > 0; }

    void clear() {
        if (owner != null) Arrays.fill(owner, 0f);
        if (background != null) Arrays.fill(background, 0f);
        Arrays.fill(output, 0f);
        Arrays.fill(band, 0f);
        Arrays.fill(slow, 0f);
        owner = background = last = null;
        lifetime = 0;
    }
}
