package com.huivos.morai;

import java.util.Arrays;

// Count microphone samples, never elapsed network or inference time. Keep a
// short lead-in while idle so a late detector cannot swallow the first word.
final class SpeechWindow {
    static final int RATE = 16000, FRAME = 512, LEAD = 10 * FRAME;
    static final int ISOLATION_MS = 512;
    private final float[] buffer = new float[24 * RATE + FRAME];
    private int size, gap, trailing, idle, voiced;
    private boolean active, trough;
    private float peak;
    private int dip, awaySamples;
    private double average;
    private String boundary;

    int sampleCount() { return size; }
    int gapMs() { return gap / 16; }
    int trailingMs() { return trailing / 16; }
    boolean active() { return active; }
    float[] audio() { return Arrays.copyOf(buffer, size); }
    float[] tail(int count) { return Arrays.copyOfRange(buffer, Math.max(0,size-count),size); }
    float[] endingAudio() {
        // Keep at least 200 ms after even a very soft syllable. Strip
        // only near-silence that was already counted as endpoint padding.
        int end = size;
        while (end > size - trailing && Math.abs(buffer[end - 1]) < .001f) end--;
        end = Math.min(size, end + RATE / 5);
        return Arrays.copyOfRange(buffer, Math.max(0, end - RATE * 12 / 5), end);
    }
    float[] head(int count) { return Arrays.copyOf(buffer, Math.min(size,count)); }
    void replaceTail(float[] samples) { System.arraycopy(samples,0,buffer,size-samples.length,samples.length); }
    String boundary() { return boundary; }

    // Only spend a second decode on a plausible clipped compound. No
    // character is added here. The client verifies the echoed suffix.
    static boolean checkEnding(String raw) {
        if (raw.length() < 4 || raw.length() > 6000) return false;
        String words = raw.replaceFirst("[，。！？,.!?\\s]+$", "");
        return words.matches("(?s).*(?:[的面段些行入]文|[何有行关]操|连接状|麦克|浏览|工具|快捷|(?:开源|聊天|软件)项|网络连|代码仓|超时时|重试间|完整内|相关信|操作体|的颜|发送消|输入内|(?:语音|文字|键盘)输)");
    }

    // null means idle. The first active block contains its lead-in.
    float[] push(float[] block, boolean detected, boolean neural) {
        return push(block, detected, neural, true);
    }

    float[] push(float[] block, boolean detected, boolean neural, boolean nearby) {
        double power = 0;
        for (float n : block) power += n * n;
        double level = Math.sqrt(power / block.length);
        peak = Math.max((float) level, peak * .99f);
        boolean voice = nearby && (detected || level >=
            (active ? Math.max(.003, Math.min(.014, peak * .055)) : neural ? .026 : .009));
        if (voice) voiced += block.length;
        if (!active && !voice) {
            idle = Math.min(60 * RATE, idle + block.length);
            int retain = Math.min(size, LEAD - block.length);
            System.arraycopy(buffer, size - retain, buffer, 0, retain);
            size = retain;
        }
        System.arraycopy(block, 0, buffer, size, block.length);
        size += block.length;
        if (!active) {
            if (!voice) return null;
            active = true;
            gap = idle;
            idle = 0;
            average = level * level;
            return audio();
        }
        // Seek a relative energy valley even if a video's voice keeps VAD
        // active. Avoid cutting at isolated consonants.
        dip = level < .004 || level * level < average * .065 ? dip + block.length : 0;
        trough = level * level < average * .2;
        average = .96 * average + .04 * level * level;
        trailing = voice ? 0 : trailing + block.length;
        return block;
    }

    boolean endpoint() { return endpoint(false); }

    boolean endpoint(boolean isolateSpeakers) {
        return endpoint(isolateSpeakers,false);
    }

    boolean endpoint(boolean isolateSpeakers, boolean away) {
        return endpoint(isolateSpeakers,away,false);
    }

    boolean endpoint(boolean isolateSpeakers, boolean away, boolean paired) {
        boundary = null;
        // Only shorten the pause after a turn long enough for speaker comparison.
        int pause = isolateSpeakers && voiced >= 50 * FRAME ? ISOLATION_MS : 768;
        if (!active) return false;
        awaySamples = away && isolateSpeakers ? awaySamples + FRAME : 0;
        if (trailingMs() >= pause) boundary = "pause";
        else if (awaySamples >= 2 * FRAME && size >= 3 * RATE &&
            (dip >= 7 * FRAME || trailingMs() >= 192 || size >= 7 * RATE &&
             (awaySamples >= 14 * FRAME && trough || awaySamples >= 48 * FRAME))) boundary = "speaker";
        // Give the PC a completed phrase at a real gap. Require both VAD
        // and low energy, so a soft consonant alone cannot split a number.
        else if (paired && size >= 8 * RATE && trailingMs() >= 288 && dip >= 6 * FRAME ||
            paired && size >= 12 * RATE && trailingMs() >= 224 && dip >= 5 * FRAME ||
            size >= 16 * RATE && (trailingMs() >= 224 || dip >= 5 * FRAME) ||
            size >= 20 * RATE && (trailingMs() >= 160 || dip >= 3 * FRAME) ||
            size >= 23 * RATE && (trailingMs() >= 64 || dip >= 2 * FRAME)) boundary = "valley";
        else if (size >= 24 * RATE) boundary = "limit";
        return boundary != null;
    }

    void reset() {
        boundary = null;
        dip = awaySamples = 0;
        average = 0;
        idle = trailing;
        active = trough = false;
        trailing = size = gap = voiced = 0;
        peak = 0;
    }
}
