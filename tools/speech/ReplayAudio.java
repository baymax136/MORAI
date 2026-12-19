package com.huivos.morai;

import java.io.*;
import java.nio.*;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Arrays;

// Run the Android foreground processing and speaker rules against the exact
// original sample ranges. Only the local Node process owns the ONNX models.
public final class ReplayAudio {
    private static final DataInputStream in=new DataInputStream(new BufferedInputStream(System.in));
    private static final DataOutputStream out=new DataOutputStream(new BufferedOutputStream(System.out));

    private static byte[] bytes(float[] samples) {
        ByteBuffer buf=ByteBuffer.allocate(4*samples.length).order(ByteOrder.LITTLE_ENDIAN);
        buf.asFloatBuffer().put(samples);
        return buf.array();
    }

    private static float[] embedding(float[] samples) {
        try {
            out.writeInt(samples.length);
            out.write(bytes(samples));
            out.flush();
            int n=in.readInt();
            if (n<=0 || n>2048) throw new IOException("Invalid vector length");
            byte[] data=in.readNBytes(4*n);
            float[] vector=new float[n];
            ByteBuffer.wrap(data).order(ByteOrder.LITTLE_ENDIAN).asFloatBuffer().get(vector);
            Arrays.fill(data,(byte)0);
            return vector;
        } catch(IOException e) { throw new UncheckedIOException(e); }
    }

    private static String readText() throws IOException {
        int size=in.readInt();
        if (size<0 || size>65536) throw new IOException("Invalid recognition length");
        return new String(in.readNBytes(size),StandardCharsets.UTF_8);
    }

    public static void main(String[] args) throws IOException {
        var mask=new SpeakerMask();
        var check=new SpeechSpeakerCheck(ReplayAudio::embedding);
        check.enableFocus(mask);
        var focus=new SpeechFocus("strong");
        var pace=new SpeechCadence();
        var pause=new PauseAudio();
        int count=in.readInt();
        if (count<1 || count>300) throw new IOException("Invalid segment count");
        int[][] frames=new int[count][5];
        for (var row:frames) for(int i=0;i<row.length;i++) row[i]=in.readInt();
        int size=in.readInt();
        if (size<1 || size>300*32000) throw new IOException("Invalid sample length");
        var data=ByteBuffer.wrap(in.readNBytes(size)).order(ByteOrder.LITTLE_ENDIAN);
        int time=0;
        try {
            for (var f:frames) {
                var seg=new SpeakerTurn();
                seg.frameId=f[0];
                seg.stopped=f[4]==1;
                var pcm=new ByteArrayOutputStream();
                for(;time<f[2];time+=32) {
                    float[] block=new float[SpeechWindow.FRAME];
                    for (int i=0;i<block.length;i++) block[i]=data.getShort()/32768f;
                    pace.observe(block,time);
                    focus.tracking(check.hasReference());
                    focus.apply(block);
                    if (time<f[1]) {
                        if(check.hasReference())pause.idle(focus.comparison(block));
                        continue;
                    }
                    if (time==f[1]) {
                        if (f[3]>=2000) seg.preceding=pause.preceding(0);
                        seg.pause=pause.begin(0);
                    }
                    if (check.hasReference()) pause.observe(focus.comparison(block));
                    if (seg.pause!=null && !seg.pause.append(focus.comparison(block))) seg.pause=null;
                    int end=seg.append(focus.comparison(block));
                    boolean enroll=!check.hasReference();
                    if (end>0 && (!enroll || end==100))
                        check.probe(seg,seg.clip(enroll?0:end-SpeakerTurn.WIDTH,end),end,enroll);
                    if (check.hasReference()) mask.apply(block);
                    pcm.write(bytes(block));
                }
                if (f[4]==1) seg.ending=pause.ending(seg.length);
                pause.boundary();
                // Get the actual X-ASR word times before checking speaker
                // changes. Keep the decoder and audio entirely in memory.
                out.writeInt(-seg.frameId);
                out.writeInt(pcm.size());
                pcm.writeTo(out);
                out.flush();
                String text=readText();
                int n=in.readInt();
                if(n<0 || n>6000) throw new IOException("Invalid token count");
                var tokens=new String[n];
                var stamps=new float[n];
                for(int i=0;i<n;i++) {
                    tokens[i]=readText();
                    stamps[i]=in.readFloat();
                }
                boolean exclude=check.compare(seg,true,f[3],()->true,tokens,stamps);
                var cuts=exclude || seg.islands.isEmpty() && seg.quiet.isEmpty() ?
                    List.<SpeakerTurn.Cut>of() : seg.align(text,tokens,stamps);
                if (!seg.quietCuts.isEmpty()) cuts=seg.quietCuts;
                out.writeInt(Integer.MIN_VALUE);
                String line=String.join("|",seg.reason,seg.detail,Boolean.toString(exclude),
                    Boolean.toString(seg.confirmed),Integer.toString(seg.checks),Integer.toString(seg.anchors),
                    Double.toString(seg.low),Double.toString(seg.high),Double.toString(seg.backgroundMatch),
                    Long.toString(pace.sustainedMs),Integer.toString(seg.changes),Boolean.toString(seg.shortCheck));
                out.writeUTF(line);
                out.writeInt(cuts.size());
                for(var cut:cuts) {
                    out.writeInt(cut.start());
                    out.writeInt(cut.end());
                    out.writeInt(seg.independent.contains(cut)?1:0);
                    out.writeInt(seg.transitions.isEmpty()?0:1);
                    out.writeInt(seg.quietCuts.contains(cut)?1:0);
                }
                out.flush();
            }
            out.writeInt(0);
            out.flush();
        } finally {
            Arrays.fill(data.array(),(byte)0);
            pause.close();
            check.release();
        }
    }
}
