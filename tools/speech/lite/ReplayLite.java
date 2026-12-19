package com.huivos.morai;

import java.io.BufferedOutputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;

// Run the same CPU-only Android focus, sample clock, endpoint and padding
// as PhoneRecognizer. Forward only audio to a local process via a pipe.
public final class ReplayLite {
    public static void main(String[] args) throws IOException {
        var input = ByteBuffer.wrap(System.in.readAllBytes()).order(ByteOrder.LITTLE_ENDIAN);
        var out = new DataOutputStream(new BufferedOutputStream(System.out));
        var focus = new SpeechFocus("strong", true);
        var window = new SpeechWindow();
        int offset = 0;
        while (input.remaining() >= 2) {
            float[] frame = new float[Math.min(SpeechWindow.FRAME, input.remaining()/2)];
            for (int i=0; i<frame.length; i++) frame[i] = input.getShort()/32768f;
            offset += frame.length;
            focus.apply(frame);
            if (window.push(frame, false, false, focus.nearSpeech()) == null) continue;
            if (window.endpoint() || !input.hasRemaining()) {
                float[] samples = window.audio();
                out.writeInt(offset-samples.length);
                out.writeInt(samples.length);
                out.writeInt(Math.max(4800, 13600-window.trailingMs()*16));
                ByteBuffer raw = ByteBuffer.allocate(samples.length * 4).order(ByteOrder.LITTLE_ENDIAN);
                raw.asFloatBuffer().put(samples);
                out.write(raw.array());
                window.reset();
            }
        }
        out.flush();
    }
}
