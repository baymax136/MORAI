package com.huivos.morai;

import static com.huivos.morai.SpeechWindow.*;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

// One native utterance, never shared between recordings. Times refer to
// the uncompressed input of the streaming recognizer, including its lead.
final class SpeakerTurn {
    static final int WIDTH = 50, STEP = 25;  // 1.6 s, 800 ms
    static final int MIN_INSERT = 36; // 1.152 s, with stricter boundary checks
    record Interval(int start, int end) {}    // voiced frame indices, end exclusive
    record Cut(int start, int end) {}         // UTF-16 text offsets
    record Reading(int start, int end, double score, double agreement) {}

    private float[] speech = new float[4 * RATE];
    private final int[] offsets = new int[24 * RATE / FRAME + 2];
    private final double[] energy = new double[offsets.length + 1];
    int length, frames;
    private int lastDue, lastBreak = -100;
    // Written by the speaker worker. The decoder never waits for a score.
    volatile int stride = STEP;
    // The decoder consumes only a sample index. A stale worker decision
    // cannot end a later turn or create invented milliseconds of silence.
    volatile int awayAt;
    boolean continuedBackground, stopped;
    PauseAudio.Clip pause;
    PauseAudio.Ending ending;
    float[] preceding;

    void clearPrelude() {
        if (preceding!=null) Arrays.fill(preceding,0f);
        preceding=null;
    }
    int changes;
    final List<SpeakerTransition.Span> transitions = new ArrayList<>();
    int dense, anchors;
    int rechecks;
    boolean learned, wholeLearned, single, shortCheck, confirmed;
    String detail = "";
    // Only the serial correction worker reads/writes the following fields.
    final List<Reading> readings = new ArrayList<>();
    final List<Interval> islands = new ArrayList<>(), distinct = new ArrayList<>();
    final List<Interval> quiet = new ArrayList<>();
    final List<Cut> quietCuts = new ArrayList<>();
    final List<Cut> independent = new ArrayList<>();
    float[] previous, opening, localOwner, other;
    int frameId;
    double backgroundMatch = Double.NaN;
    double ownerQuality;
    boolean enrolled, incomplete;
    long nanos;
    int checks;
    double low = Double.NaN, high = Double.NaN;
    String reason = "same";

    // Called by the decoder. The first chunk can also include the lead-in.
    int append(float[] pcm) {
        int due = 0;
        for (int i = 0; i + FRAME <= pcm.length; i += FRAME) {
            double power = 0;
            for (int j = i; j < i + FRAME; j++) power += pcm[j] * pcm[j];
            if (power < FRAME * .009 * .009) continue;
            if (frames * FRAME == speech.length) speech = Arrays.copyOf(speech, speech.length * 2);
            System.arraycopy(pcm, i, speech, frames * FRAME, FRAME);
            energy[frames+1] = energy[frames] + power;
            if (frames > 0 && length + i - end(frames) >= 6 * FRAME) lastBreak = frames;
            offsets[frames++] = length + i;
            int step = frames - lastBreak <= 75 ? Math.min(STEP, stride) : stride;
            if (frames == WIDTH || frames == 100 ||
                (frames > WIDTH && frames - lastDue >= step && (frames > 100 || frames <= 88))) {
                lastDue = due = frames;
            }
        }
        length += pcm.length;
        return due;
    }

    float[] clip(int from, int to) { return Arrays.copyOfRange(speech, from * FRAME, to * FRAME); }
    int start(int frame) { return offsets[frame]; }
    int end(int exclusive) { return offsets[exclusive - 1] + FRAME; }
    double level(int from, int to) {
        return to > from ? Math.sqrt((energy[to]-energy[from]) / ((to-from)*FRAME)) : 0;
    }

    boolean away() { return awayAt > 0 && frames - awayAt <= 30; }

    // Gaps shorter than the dictation endpoint can still delimit a second
    // speaker. Never estimate character offsets from an audio percentage.
    List<Interval> separated() {
        var groups = new ArrayList<Interval>();
        int from = 0;
        for (int i = 1; i <= frames; i++) {
            // Natural intraphrase silences often split a short preamble
            // from the rest of one speaker. Recheck the combined run; both
            // ends must still agree before any removal.
            if (i == frames || start(i) - end(i) >= (i - from < MIN_INSERT ? 8 : 6) * FRAME) {
                if (i - from >= MIN_INSERT && i - from <= 156 && (from != 0 || i != frames))
                    groups.add(new Interval(from, i));
                from = i;
            }
        }
        return groups;
    }

    void observe(double score) {
        if (!Double.isFinite(score)) return;
        if (!Double.isFinite(low) || score < low) low = score;
        if (!Double.isFinite(high) || score > high) high = score;
    }

    void clear() {
        clearPrelude();
        if (ending!=null) { ending.clear(); ending=null; }
        if (pause!=null) { pause.clear(); pause=null; }
        Arrays.fill(speech, 0);
        Arrays.fill(energy, 0);
        if (previous != null) Arrays.fill(previous, 0);
        if (opening != null) Arrays.fill(opening,0f);
        if (localOwner != null) Arrays.fill(localOwner, 0);
        if (other != null) Arrays.fill(other,0f);
        previous = opening = localOwner = other = null;
    }

    private static boolean separator(int c) {
        return Character.isWhitespace(c) || "，。！？、；：,.!?;:".indexOf(c) >= 0;
    }

    float emissionDelay(float first, float last) {
        float lead = first - start(0) / (float) RATE;
        float tail = last - end(frames) / (float) RATE;
        if (lead < -.16f || lead > .95f || tail < -.65f || tail > .9f || Math.abs(lead - tail) > .75f) return Float.NaN;
        if (lead > .35f && tail > 0 || lead > .23f && tail > .23f)
            return lead - tail > .30f ? (3 * lead + tail) / 4 : (lead + tail) / 2;
        return 0;
    }

    // Only tolerate punctuation/spacing changes between token boundaries.
    // Never interpolate offsets over changed words, code or numeric punctuation.
    // Reject unknown units, missing ticks, normalization changes and ambiguous
    // boundaries. Keep all offsets local to this frame, never in diagnostics.
    List<Cut> align(String raw, String[] tokens, float[] seconds) {
        var cuts = new ArrayList<Cut>();
        independent.clear();
        detail = "tokens";
        quietCuts.clear();
        if (islands.isEmpty() && quiet.isEmpty() || tokens == null || seconds == null || tokens.length != seconds.length ||
            tokens.length == 0 || tokens.length > 6000 || raw.length() > 6000) return cuts;
        int[] starts = new int[tokens.length], ends = new int[tokens.length];
        int pos = 0;
        var words = new ArrayList<Integer>();
        for (int i = 0; i < tokens.length; i++) {
            if (tokens[i] == null || !Float.isFinite(seconds[i]) || seconds[i] < 0 ||
                seconds[i] * RATE > length + RATE || i > 0 && seconds[i] < seconds[i-1]) return cuts;
            String token = tokens[i].replace('▁', ' ').trim();
            if (token.isEmpty()) continue;
            boolean word = token.codePoints().anyMatch(Character::isLetterOrDigit);
            if (token.codePoints().allMatch(SpeakerTurn::separator)) {
                if (raw.startsWith(token, pos)) pos += token.length();
                continue;
            }
            while (pos < raw.length() && separator(raw.charAt(pos)) && !raw.startsWith(token, pos)) {
                if (pos > 0 && pos + 1 < raw.length() && Character.isDigit(raw.charAt(pos-1))
                    && Character.isDigit(raw.charAt(pos+1)) && !Character.isWhitespace(raw.charAt(pos))) return cuts;
                pos++;
            }
            if (word) words.add(i);
            starts[i] = pos;
            if (!raw.regionMatches(true, pos, token, 0, token.length())) return cuts;
            pos += token.length();
            ends[i] = pos;
        }
        while (pos < raw.length() && separator(raw.charAt(pos))) pos++;
        if (pos != raw.length() || words.size() < 3) return cuts;
        if (!quiet.isEmpty()) {
            detail="boundary";
            for (var span:quiet) {
                int a=span.start()==0 ? 0 : wordBreak(words,seconds,start(span.start())/(float)RATE);
                int b=span.end()==frames ? words.size() : wordBreak(words,seconds,end(span.end())/(float)RATE);
                // At a falling edge the last quiet syllable may still
                // belong to the owner. Tighten, never widen, to a nearby
                // sentence boundary when both interpretations are possible.
                if (a>0 && a+1<b && seconds[words.get(a+1)]-seconds[words.get(a)]<=.55f &&
                    raw.substring(ends[words.get(a)],starts[words.get(a+1)]).matches(".*[。！？.!?].*")) a++;
                if (a<0 || b<a || b-a>20 || a==0 && b==words.size() ||
                    a>0 && a<3 || b<words.size() && words.size()-b<3) continue;
                // Sometimes X-ASR was silent throughout a confirmed gap.
                // Retain that position only as a replay alignment anchor.
                if (a==b && (a==0 || b==words.size())) continue;
                int from=starts[words.get(a)], to=a==b?from:ends[words.get(b-1)];
                var cut=new Cut(from,to);
                quietCuts.add(cut);
                if (to>from) cuts.add(cut);
            }
            if (!cuts.isEmpty()) detail="quietVoice";
            return cuts;
        }
        // X-ASR token emissions can trail the waveform. Only compensate a
        // common bounded lag visible at BOTH ends. Ignore punctuation ticks.
        detail = "lag";
        float lag = emissionDelay(seconds[words.get(0)], seconds[words.get(words.size() - 1)]);
        if (!Float.isFinite(lag)) return cuts;
        detail = "boundary";
        for (Interval span : islands) {
            float begin = start(span.start) / (float) RATE;
            float finish = end(span.end) / (float) RATE;
            int first = -1, last = -1;
            for (int j = 0; j < words.size(); j++) {
                float time = seconds[words.get(j)] - lag;
                if (time < begin - (span.start == 0 ? .08f : 0) || time > finish + .128f) continue;
                if (first < 0) first = j;
                last = j;
            }
            // If the common delay drifts, accept a small local offset
            // only across a clear token gap coinciding with acoustic silence.
            if (span.start > 0 && first > 0 && first < words.size()) {
                int candidate = first - 1;
                float time = seconds[words.get(candidate)] - lag;
                if (candidate > 0 && time >= begin - .14f &&
                    time - end(span.start) / (float) RATE >= .15f &&
                    time - (seconds[words.get(candidate - 1)] - lag) >= .36f &&
                    seconds[words.get(first)] - lag > begin + .12f) first = candidate;
            }
            if (first < 0 || last <= first || last - first > 35 ||
                (first == 0) != (span.start == 0) || (last == words.size() - 1) != (span.end == frames)) continue;
            var proposed = transitions.stream().filter(s -> s.range().equals(span)).findFirst().orElse(null);
            // Do not count the first Chinese token following a confirmed
            // English aside as part of the aside solely due to ASR lookahead.
            // Tighten the right edge only. Never expand a cut into speech.
            if (proposed != null && distinct.contains(span) && proposed.last() + 1 == last &&
                seconds[words.get(last)] - lag > finish + .064f &&
                seconds[words.get(last)] - seconds[words.get(last-1)] >= .32f &&
                tokens[words.get(last-1)].matches(".*[A-Za-z].*") &&
                tokens[words.get(last)].matches(".*[㐀-鿿].*")) last--;
            // The acoustic and lexical boundaries are computed separately.
            // Even a one-word disagreement would risk eating the owner's reply.
            if (proposed != null && (proposed.first() != first || proposed.last() != last)) continue;
            int a = words.get(first), b = words.get(last);
            if (seconds[a] - lag > begin + .55f || seconds[b] - lag < finish - .70f) continue;
            if (first > 0) {
                float previous = seconds[words.get(first - 1)];
                float gap = seconds[a] - previous;
                if (gap < .20f || previous - lag > end(span.start) / (float) RATE + (gap > .36f ? .14f : .08f)) continue;
            }
            if (last + 1 < words.size()) {
                float next = seconds[words.get(last + 1)];
                float gap = next - seconds[b];
                if (gap < .20f || next - lag < start(span.end) / (float) RATE - (gap > .36f ? .128f : .08f)) continue;
            }
            if (first != 0 || last != words.size() - 1) {
                var cut = new Cut(starts[a], ends[b]);
                cuts.add(cut);
                if (distinct.contains(span)) independent.add(cut);
            }
        }
        if (!cuts.isEmpty()) detail = "";
        return cuts;
    }

    // Look for an actual gap in token emissions near a measured volume
    // transition. ASR lookahead is bounded, not proportional to duration.
    private int wordBreak(List<Integer> words,float[] times,float edge) {
        int best=-1;
        float score=Float.NEGATIVE_INFINITY;
        for(int i=1;i<words.size();i++) {
            float a=times[words.get(i-1)], b=times[words.get(i)];
            if (b-a<.195f || b<edge+.20f || a>edge+.65f || a<edge-2.8f || b>edge+3.5f) continue;
            float value=Math.min(.7f,b-a)-Math.max(0,Math.max(a-edge-.5f,edge+.5f-b))*2;
            if (value>score && value>.12f) { best=i; score=value; }
        }
        return best;
    }
}
