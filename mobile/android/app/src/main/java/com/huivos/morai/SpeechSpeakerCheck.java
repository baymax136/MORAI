package com.huivos.morai;

import static com.huivos.morai.SpeechWindow.*;
import com.k2fsa.sherpa.onnx.OnlineStream;
import com.k2fsa.sherpa.onnx.SpeakerEmbeddingExtractor;
import com.k2fsa.sherpa.onnx.SpeakerEmbeddingExtractorConfig;
import java.util.Arrays;
import java.util.function.Function;
import java.util.function.BooleanSupplier;

// The correction worker owns the extractor and this recording's reference.
// Never serialize an embedding or use it as authorization to share audio.
final class SpeechSpeakerCheck {
    private final Function<float[], float[]> extract;
    private SpeakerMask mask;
    private SpeakerEmbeddingExtractor extractor;
    private volatile float[] reference;
    // Keep the first reliable speaker as the permanent anchor. At most
    // two additional utterances or independent local pairs can protect it.
    private final float[][] examples = new float[2][];
    private final float[][] background = new float[4][];
    // Only the serial comparison worker touches this recording-local reference.
    private final BackgroundSequence sequence = new BackgroundSequence();
    private int nextBackground, learned, shortChecks, rechecks, singleChecks;
    private double ownerLevel;
    private boolean failed, strongReference;
    private int compared, changes, windows, tooShort, mixed, processed;

    SpeechSpeakerCheck(String model) {
        extract = samples -> {
            if (extractor == null) {
                var config = new SpeakerEmbeddingExtractorConfig(model, 1, false, "cpu");
                extractor = new SpeakerEmbeddingExtractor(null, config);
            }
            return embedding(samples);
        };
    }

    SpeechSpeakerCheck(Function<float[], float[]> extract) { this.extract = extract; }

    void enableFocus(SpeakerMask mask) { this.mask = mask; }

    static double similarity(float[] a, float[] b) {
        if (a.length != b.length) return Double.NaN;
        double dot = 0, aa = 0, bb = 0;
        for (int i = 0; i < a.length; i++) {
            dot += a[i] * b[i];
            aa += a[i] * a[i];
            bb += b[i] * b[i];
        }
        return dot / Math.sqrt(aa * bb);
    }

    // A low whole-utterance score can hide the main speaker returning in
    // the middle. Require consistent, overlapping votes across ALL voiced
    // samples, including the tail after the last live window.
    static boolean consistent(double start, double end, double agreement) {
        return start < .51 && end < .53 && agreement >= .72;
    }

    private float[] embedding(float[] samples) {
        OnlineStream stream = extractor.createStream();
        try {
            stream.acceptWaveform(samples, RATE);
            stream.inputFinished();
            return extractor.isReady(stream) ? extractor.compute(stream) : null;
        } finally { stream.release(); }
    }

    // Live windows and final checks run on the same FIFO worker. Never
    // wait for a whole-utterance mismatch before looking for another voice.
    boolean hasReference() { return reference != null; }

    int references() {
        return reference == null ? 0 : 1 + (examples[0] == null ? 0 : 1) + (examples[1] == null ? 0 : 1);
    }

    private double match(float[] voice) {
        double primary = similarity(reference, voice);
        if (!Double.isFinite(primary)) return Double.NaN;
        double best = primary;
        for (float[] sample : examples) {
            if (sample != null) best = Math.max(best, similarity(sample, voice));
        }
        // Extra references can only protect words, never lower the score.
        return Math.max(primary, .35 * primary + .65 * best);
    }

    private boolean remember(float[] voice) {
        for (int i = 0; i < examples.length; i++) {
            if (examples[i] == null) { examples[i] = voice.clone(); return true; }
            if (similarity(examples[i], voice) >= .94) return false;
        }
        return false;
    }

    // Stage only the best pair in a turn. Neither an extra example nor a
    // window overlapping the enrollment clip can vote for its own promotion.
    private void considerOwner(SpeakerTurn t, float[] vector, int end, double agreement) {
        if (references() >= 3 || t.previous == null || !(agreement >= .73) || t.readings.isEmpty()) return;
        var last = t.readings.get(t.readings.size()-1);
        int step = end-last.end();
        if (step < 20 || step > 38 || last.start() < (t.enrolled ? 100 : 0) ||
            t.end(end)-t.start(last.start()) > (end-last.start()+12)*FRAME) return;
        double a = similarity(reference,t.previous), b = similarity(reference,vector);
        if (!(Math.min(a,b) >= .63 && Math.max(a,b) >= .68)) return;
        double quality = Math.min(a,b) + .25*agreement;
        if (quality <= t.ownerQuality) return;
        if (t.localOwner != null) Arrays.fill(t.localOwner,0f);
        t.localOwner = (a >= b ? t.previous : vector).clone();
        t.ownerQuality = quality;
    }

    // Only corroborated, non-owner audio can supply a later short-phrase
    // match. Keep a bounded set of recent voices for this recording only.
    private void rememberBackground(float[] voice, boolean whole) {
        int index = nextBackground;
        for (int i=0;i<background.length;i++) {
            if (background[i] == null || !(similarity(background[i],voice) >= .67)) continue;
            if (whole) {
                Arrays.fill(background[i],0f);
                background[i] = voice.clone();
            }
            return;
        }
        if (background[index] != null) Arrays.fill(background[index],0f);
        background[index] = voice.clone();
        nextBackground = (index + 1) % background.length;
    }

    private float[] nearestBackground(float[] a, float[] b) {
        double best = -1;
        float[] nearest = null;
        for (float[] other : background) {
            if (other == null) continue;
            double score = Math.min(similarity(other,a),similarity(other,b));
            if (score > best) { nearest = other; best = score; }
        }
        return nearest;
    }

    private boolean matchesBackground(float[] a, float[] b, double minimum) {
        for (float[] other : background) {
            if (other != null && similarity(other,a) >= minimum && (a == b || similarity(other,b) >= minimum))
                return true;
        }
        return false;
    }

    private float[] measure(SpeakerTurn turn, float[] clip, boolean window) {
        long begin = System.nanoTime();
        try {
            if (window) { windows++; turn.checks++; }
            return extract.apply(clip);
        } finally {
            turn.nanos += System.nanoTime() - begin;
        }
    }

    private float[] timed(SpeakerTurn turn, float[] clip, boolean window) {
        try { return measure(turn, clip, window); }
        finally { Arrays.fill(clip, 0f); }
    }

    void probe(SpeakerTurn turn, float[] clip, int end, boolean enroll) {
        float[] vector = null;
        try {
            if (failed) return;
            if (enroll) {
                if (reference != null) return;
                vector = measure(turn, clip, false);
                accept(vector);
                strongReference = turn.enrolled = reference != null;
                if (mask != null && strongReference) {
                    ownerLevel = turn.level(0,end);
                    mask.learn(clip, true);
                }
                return;
            }
            if (reference == null) return;
            int first = end - clip.length / FRAME;
            vector = measure(turn, clip, true);
            double score = vector == null ? Double.NaN : match(vector);
            double agreement = turn.previous == null ? 1 : vector == null ? Double.NaN : similarity(turn.previous, vector);
            if (!Double.isFinite(score)) turn.incomplete = true;
            int size = turn.readings.size();
            double prior = size == 0 ? Double.NaN : turn.readings.get(size - 1).score();
            if (mask != null && strongReference && !turn.incomplete) {
                if (first==0 && turn.opening==null && score<.40) turn.opening=vector.clone();
                considerOwner(turn, vector, end, agreement);
                boolean paired = score < .54 && prior < .54 && Math.min(score,prior) < .51 && agreement >= .76 &&
                    end - turn.readings.get(size-1).end() <= SpeakerTurn.STEP;
                if (paired) {
                    // Do not let this turn corroborate itself as a known
                    // background. Publish the sample only after comparison.
                    if (Math.max(score,prior) < .48 && agreement >= .80 &&
                        end - turn.readings.get(size-1).end() >= 16 && turn.other == null)
                        turn.other = vector.clone();
                    if (turn.awayAt == 0) {
                        turn.changes++;
                        mask.learn(clip, false);
                    }
                    turn.awayAt = end;
                } else turn.awayAt = 0;
                if (size == 1 && score >= .72 && prior >= .72) mask.learn(clip, true);
            }
            if (turn.stride < SpeakerTurn.STEP) turn.dense++;
            // Scan an extra window at a transition. Stable speech gets a
            // longer stride, still overlapping with the preceding window.
            if (turn.stride != 12 && ((score < .50 && !(prior < .50)) ||
                Math.abs(score - prior) > .22)) turn.stride = 12;
            else turn.stride = score >= .63 && prior >= .63 ? 36 : SpeakerTurn.STEP;
            turn.readings.add(new SpeakerTurn.Reading(first, end, score, agreement));
            turn.observe(score);
            if (turn.previous != null) Arrays.fill(turn.previous, 0f);
            turn.previous = vector;
            vector = null;
        } catch (RuntimeException | LinkageError ex) {
            failed = turn.incomplete = true;
        } finally {
            Arrays.fill(clip, 0f);
            if (vector != null) Arrays.fill(vector, 0f);
        }
    }

    // For brief speech retain most of the acoustic context in each
    // comparison. Require higher consistency because the views overlap more.
    private static int checkWidth(int frames) {
        return frames < SpeakerTurn.WIDTH ? (frames * 9 + 9) / 10 : Math.min(56, (frames * 3 + 3) / 4);
    }

    private void finishWindows(SpeakerTurn t, BooleanSupplier allow) {
        int last = t.readings.isEmpty() ? 0 : t.readings.get(t.readings.size() - 1).end();
        int width = Math.min(SpeakerTurn.WIDTH, checkWidth(t.frames));
        // Short phrases still need two distinct views, even if a live
        // 1.6 s window exists. Never treat uncovered audio as an agreement.
        if (t.frames < 67) {
            for (int end : new int[]{width, t.frames}) {
                if (!allow.getAsBoolean()) { t.incomplete = true; return; }
                probe(t, t.clip(end - width, end), end, false);
            }
        } else if (last < t.frames && allow.getAsBoolean()) {
            probe(t, t.clip(t.frames - width, t.frames), t.frames, false);
        }
        int through = t.enrolled ? 100 : 0;
        for (var r : t.readings) {
            if (r.start() > through) t.incomplete = true;
            through = Math.max(through, r.end());
        }
        if (through < t.frames) t.incomplete = true;
    }

    private void findInserts(SpeakerTurn t, int gap, BooleanSupplier allow) {
        // Require a positive match elsewhere in the same utterance and
        // two low, mutually agreeing local scores inside a quiet-bounded run.
        // A large contrast may also be a quiet main speaker next to a
        // distant voice. Require two local votes and a separate main window.
        boolean contrast = t.high < .65 && !t.enrolled;
        if (!(t.low < .62) || contrast && !(t.high >= .58 && t.low < .31 && t.high - t.low >= .32)) {
            t.detail = "anchor"; return;
        }
        t.detail = "silence";
        int attempts = 0;
        for (var run : t.separated()) {
            int a = run.start(), b = run.end();
            t.detail = "isolation";
            if (a == 0 && gap < ISOLATION_MS || t.enrolled && a < 100) continue;
            boolean brief = b - a < SpeakerTurn.WIDTH;
            // A 1.6 s window over a shorter insert includes the owner's
            // return. Borderline scores only trigger another acoustic check.
            boolean boundaryProbe = t.low >= .55 && brief && t.high >= .73 && references() >= 2;
            if (t.low >= .55 && !boundaryProbe) continue;
            if (brief && (!(t.high >= .65 || t.enrolled) ||
                (a > 0 && t.start(a) - t.end(a) < 8 * FRAME) ||
                (b < t.frames && t.start(b) - t.end(b) < 8 * FRAME))) continue;
            boolean low = false, veto = false, adjacentMain = t.enrolled;
            int inside = 0;
            for (var r : t.readings) {
                int overlap = Math.min(r.end(), b) - Math.max(r.start(), a);
                if (overlap <= 0 && r.score() >= (contrast ? .58 : .60)) adjacentMain = true;
                if (overlap >= (r.end() - r.start()) * (brief ? .56 : .62) && r.score() < (boundaryProbe ? .62 : .55)) low = true;
                if (r.start() >= a && r.end() <= b) {
                    if (!(r.score() < .53)) veto = true;
                    if (r.score() < .51) inside++;
                }
            }
            if (!low || veto || !adjacentMain) {
                t.detail = veto ? "owner" : !adjacentMain ? "anchor" : "coverage"; continue;
            }
            t.detail = "agreement";
            if (++attempts > 2 || !allow.getAsBoolean()) { t.incomplete = true; return; }
            int width = checkWidth(b - a);
            float[] head = null, tail = null;
            try {
                head = timed(t, t.clip(a, a + width), true);
                if (head == null || !allow.getAsBoolean()) { t.incomplete = true; return; }
                tail = timed(t, t.clip(b - width, b), true);
                if (tail == null) { t.incomplete = true; return; }
                double x = match(head), y = match(tail);
                t.observe(x);
                t.observe(y);
                // Permit a borderline endpoint only when two additional
                // windows wholly inside the pause boundaries agree.
                double agreement = similarity(head, tail);
                if (references() >= 2 && t.high >= .70 && x < .46 && y < .46 && agreement >= .86 &&
                    (a == 0 || t.start(a) - t.end(a) >= 8 * FRAME) &&
                    (b == t.frames || t.start(b) - t.end(b) >= 8 * FRAME)) t.distinct.add(run);
                if (contrast) {
                    if (x < .43 && y < .43 && agreement >= .84) t.islands.add(run);
                } else if (brief) {
                    double cutoff = boundaryProbe ? .46 : .49;
                    if (x < cutoff && y < cutoff && agreement >= (boundaryProbe ? .88 : .86)) t.islands.add(run);
                } else if (x < .52 && y < .52 && agreement >= .77 ||
                    inside >= 2 && x < .55 && y < .55 && agreement >= .82) t.islands.add(run);
            } finally {
                if (head != null) Arrays.fill(head, 0f);
                if (tail != null) Arrays.fill(tail, 0f);
            }
        }
    }

    boolean compare(SpeakerTurn t, boolean filter, int gap, BooleanSupplier allow) {
        return compare(t,filter,gap,allow,null,null);
    }

    // A short reply can still be intentional. Without a known background
    // speaker, only report a possible tail. The final transcript must show
    // it was actually the last frame. Never enroll from such a short clip.
    private boolean briefReply(SpeakerTurn t, BooleanSupplier allow, boolean tailEligible, boolean checkPause) {
        t.shortCheck = true;
        shortChecks++;
        t.reason = "uncertain";
        t.detail = "shortMatch";
        int width = t.frames - Math.max(2,t.frames/9);
        float[] head = null, tail = null;
        try {
            head = timed(t,t.clip(0,width),true);
            if (head == null || !allow.getAsBoolean()) { t.reason = "incomplete"; return false; }
            tail = timed(t,t.clip(t.frames-width,t.frames),true);
            if (tail == null || !allow.getAsBoolean()) { t.reason = "incomplete"; return false; }
            double x = match(head), y = match(tail);
            if (!Double.isFinite(x+y)) { t.reason = "invalid"; return false; }
            t.observe(x);
            t.observe(y);
            compared++;
            if (t.high >= .55) { t.reason = "same"; t.detail = "owner"; return false; }
            changes++;
            boolean softer = t.level(0,t.frames) < .80 * ownerLevel;
            float[] other = nearestBackground(head,tail);
            double agreement = similarity(head,tail);
            if (checkPause && t.high<.20 && agreement>=.72 && allow.getAsBoolean()) {
                // Check for a different video speaker even when the first
                // background was already identified. No single short voice
                // may authorize deletion. Require the editor's pair check.
                checkPrelude(t,allow);
                if (t.confirmed || !(t.high<.20) || !allow.getAsBoolean()) return false;
            }
            if (tailEligible && t.high < .20 && agreement >= .87 && allow.getAsBoolean()) {
                float[] whole = timed(t,t.clip(0,t.frames),true);
                try {
                    if (whole == null || !allow.getAsBoolean()) { t.reason="incomplete"; return false; }
                    double score=match(whole);
                    if (!Double.isFinite(score)) { t.reason="invalid"; return false; }
                    t.observe(score);
                    if (score < .20 && similarity(whole,head)>=.88 && similarity(whole,tail)>=.88) {
                        t.reason="tail";
                        t.detail="tailVoice";
                        t.confirmed=true;
                        return false;
                    }
                } finally {
                    if (whole!=null) Arrays.fill(whole,0f);
                }
            }
            if (other == null) { t.detail="noProfile"; return false; }
            double bg = Math.min(similarity(other,head),similarity(other,tail));
            t.backgroundMatch=bg;
            boolean repeat = t.high < (softer ? .47 : .38) && bg >= (t.frames < 20 ? .59 : .55) &&
                bg - t.high >= (softer ? .18 : .26) && agreement >= .80;
            boolean shortStrongMatch = t.frames < 18 && bg >= .54 && bg - t.high >= .22 &&
                t.high < .35 && agreement >= .65;
            if (!repeat && softer && (shortStrongMatch || t.frames >= 18 && t.high < .39 &&
                bg - t.high >= .16 && bg >= .51 && agreement >= .84) && allow.getAsBoolean()) {
                float[] full = timed(t,t.clip(0,t.frames),true);
                try {
                    if (full != null && allow.getAsBoolean()) {
                        double score = match(full);
                        t.observe(score);
                        repeat = score < .39 && similarity(other,full) >= Math.max(shortStrongMatch ? .58 : .55,score+.20);
                    }
                } finally {
                    if (full != null) Arrays.fill(full,0f);
                }
            }
            if (repeat) {
                t.reason = "candidate";
                t.detail = "shortVideo";
                t.confirmed = true;
                return true;
            }
            mixed++;
            return false;
        } finally {
            if (head != null) Arrays.fill(head,0f);
            if (tail != null) Arrays.fill(tail,0f);
        }
    }

    // Never relax a whole-frame threshold to remove mixed speech. Ask
    // CAM++ again on the *inside* of the candidate, without its neighbours.
    private boolean continuous(SpeakerTurn t, String[] tokens, float[] times, BooleanSupplier allow) {
        if (mask == null || t.incomplete || !strongReference) return false;
        boolean single = references() == 1;
        var runs = SpeakerTransition.candidates(t,tokens,times);
        if (runs.isEmpty() || !allow.getAsBoolean()) return false;
        var span = runs.get(0);
        int a = span.range().start(), b = span.range().end();
        int width = checkWidth(b-a);
        float[] head = null, tail = null;
        try {
            t.detail = "transition";
            t.rechecks++;
            rechecks++;
            if (single) { t.single = true; singleChecks++; }
            head = timed(t,t.clip(a,a+width),true);
            if (head == null || !allow.getAsBoolean()) { t.incomplete = true; return false; }
            tail = timed(t,t.clip(b-width,b),true);
            if (tail == null || !allow.getAsBoolean()) { t.incomplete = true; return false; }
            double x = match(head), y = match(tail);
            t.observe(x);
            t.observe(y);
            boolean brief = b-a < 60;
            // With a strong main-speaker anchor, corroborating windows may
            // recover a borderline endpoint, never an interior owner vote.
            double agreement = similarity(head,tail);
            double side = Math.sqrt((a*Math.pow(t.level(0,a),2)+(t.frames-b)*Math.pow(t.level(b,t.frames),2)) /
                (t.frames-(b-a)));
            boolean softer = t.level(a,b) < .82 * side;
            boolean known = matchesBackground(head,tail,.62);
            // With one reference require a distinct voice on both sides
            // of the proposed cut, plus contrast or a background match.
            boolean distinct = agreement >= (brief ? .86 : .79) && Math.max(x,y) < .48 &&
                t.high - Math.max(x,y) >= .24 && (softer || known || Math.max(x,y) < .32);
            if ((single || b-a < SpeakerTurn.MIN_INSERT) && !distinct) return false;
            boolean clear = t.high >= .72 && agreement >= (brief ? .89 : .82);
            double max = brief ? (clear ? .51 : .49) : (clear && span.confidence() >= 1 ? .55 : .53);
            // Calibrate a short edge against two clear owner windows on
            // the other side. This cannot turn a weak reference into a cut.
            boolean relative = brief && (a == 0 || b == t.frames) && references() == 3 && agreement >= .87 &&
                x < .57 && y < .57 && Math.min(x,y) < .55 && t.low < .55 &&
                t.readings.stream().filter(r -> (r.end() <= a || r.start() >= b-2) &&
                    r.score() > Math.max(.78,Math.max(x,y)+.24)).count() >= 2;
            if (!distinct && !relative && !(x < max && y < max && Math.min(x,y) < .50 &&
                agreement >= (brief ? .87 : .76))) return false;
            if (distinct) {
                t.distinct.add(span.range());
                rememberBackground(head,false);
            }
            t.transitions.add(span);
            t.islands.add(span.range());
            return true;
        } finally {
            if (head != null) Arrays.fill(head,0f);
            if (tail != null) Arrays.fill(tail,0f);
        }
    }

    // A video may be audible during an entire VAD pause. Check two
    // disjoint parts against the owner AND against the next short sound.
    // A compressed voiced-only clip can lose the quieter speaker, so keep
    // that view only as a veto when it contains the returning owner.
    private void pauseVoice(SpeakerTurn t, BooleanSupplier allow) {
        shortChecks++;
        t.shortCheck=true;
        t.reason="uncertain";
        t.detail="pauseMismatch";
        float[][] vectors=new float[4][];
        try {
            for (int i=0;i<4;i++) {
                if (!allow.getAsBoolean()) { t.reason="incomplete"; return; }
                float[] samples=switch(i) {
                    case 0 -> t.clip(0,t.frames);
                    case 1 -> Arrays.copyOf(t.pause.speech,t.pause.used);
                    case 2 -> t.pause.first;
                    default -> t.pause.last;
                };
                vectors[i]=timed(t,samples,true);
                if (vectors[i]==null || !allow.getAsBoolean()) { t.reason="incomplete"; return; }
                double score=match(vectors[i]);
                if (!Double.isFinite(score)) { t.reason="invalid"; return; }
                t.observe(score);
                if (i==0) compared++;
                if (score>=.27) {
                    if (i<2 && score>=.55) { t.reason="same"; t.detail="owner"; }
                    return;
                }
            }
            double common=similarity(vectors[2],vectors[3]);
            double bg=Math.min(similarity(vectors[1],vectors[2]),similarity(vectors[1],vectors[3]));
            t.backgroundMatch=bg;
            changes++;
            if (common>=.46 && bg>=.49 && bg-t.high>=.32) {
                t.confirmed=true;
                t.reason="tail";
                t.detail="pauseVoice";
            } else mixed++;
        } finally {
            for (float[] v:vectors) if (v!=null) Arrays.fill(v,0f);
        }
    }

    // A sub-second end cannot enroll a speaker or cut text by itself.
    // Compare two disjoint recordings, their union and the last syllable.
    // Agreement on overlapping windows alone is never enough.
    private void checkEnding(SpeakerTurn t,BooleanSupplier allow) {
        t.reason="uncertain";
        t.detail="endMismatch";
        t.shortCheck=true;
        shortChecks++;
        var end=t.ending;
        if (!end.quiet(ownerLevel)) return;
        float[] joint=Arrays.copyOf(end.before(),end.before().length+end.speech().length);
        System.arraycopy(end.speech(),0,joint,end.before().length,end.speech().length);
        float[][] views={end.before(),end.speech(),joint,
            Arrays.copyOfRange(end.speech(),end.speech().length-12*FRAME,end.speech().length)};
        float[][] vectors=new float[4][];
        boolean single=references()==1;
        try {
            for (int i=0;i<views.length;i++) {
                if (!allow.getAsBoolean()) { t.reason="incomplete"; return; }
                vectors[i]=timed(t,views[i],true);
                if (vectors[i]==null || !allow.getAsBoolean()) { t.reason="incomplete"; return; }
                double owner=match(vectors[i]);
                if (!Double.isFinite(owner)) { t.reason="invalid"; return; }
                t.observe(owner);
                if (i==0) compared++;
                if (owner >= (single ? .10 : .18)) {
                    if (i>0 && owner>=.55) { t.reason="same"; t.detail="owner"; }
                    return;
                }
            }
            double sides=similarity(vectors[0],vectors[1]);
            double bridge=Math.min(similarity(vectors[0],vectors[2]),similarity(vectors[1],vectors[2]));
            t.backgroundMatch=bridge;
            if (sides >= (single ? .30 : .26) && bridge >= (single ? .62 : .56) &&
                similarity(vectors[1],vectors[3])>=.58 && bridge-t.high>=.48) {
                changes++;
                t.confirmed=true;
                t.reason="tail";
                t.detail="endVoice";
            } else mixed++;
        } finally {
            for (float[] samples:views) Arrays.fill(samples,0f);
            for (float[] v:vectors) if (v!=null) Arrays.fill(v,0f);
        }
    }

    // An audible video can fill the entire pause. Test the inside of a
    // quiet run, without mixing loud owner speech into either vote.
    private boolean quietPassages(SpeakerTurn t,BooleanSupplier allow) {
        if (t.enrolled || t.incomplete || references()!=3 || t.frames<80 ||
            !(t.high>=.60) || t.readings.size()<2) return false;
        int n=t.frames, first=0, budget=2;
        double level=t.level(0,n), limit=Math.min(.066,level*.68);
        for (int i=0;i<=n && budget>0;i=Math.min(n,i+4)) {
            if (i<n && t.level(i,Math.min(i+4,n))<limit) continue;
            int a=first, b=i;
            first=i+4;
            if (b-a>=16 && b-a<=88 && n-(b-a)>=50 && (a==0 || a>=25) && (b==n || b<=n-25) &&
                t.end(b)-t.start(a)<=3*RATE && (a==0 || b-a>=24) &&
                t.level(a,b)<level*.54 && (a==0 || t.level(a-25,a)>limit*1.18) &&
                (b==n || t.level(b,b+25)>limit*1.35)) {
                boolean low=false, owner=false;
                for (var r:t.readings) {
                    int overlap=Math.min(b,r.end())-Math.max(a,r.start());
                    if (overlap>=20 && r.score()<.32) low=true;
                    if (overlap>=40 && r.score()>=.55) owner=true;
                }
                // A preamble shorter than the streaming window is
                // masked by the first loud syllable. Require a sharper
                // contrast there and an independent transcript veto.
                if (!owner && (low || a==0 && b<=40 && t.level(a,b)<level*.38)) {
                    if (!allow.getAsBoolean()) break;
                    budget--;
                    int width=(b-a)*4/5;
                    t.rechecks++;
                    rechecks++;
                    float[] x=timed(t,t.clip(a,a+width),true), y=null;
                    try {
                        if (x==null || !allow.getAsBoolean()) break;
                        double left=match(x), ceiling=low?.26:.18;
                        if (left<ceiling) {
                            y=timed(t,t.clip(b-width,b),true);
                            if (y==null || !allow.getAsBoolean()) break;
                            double right=match(y);
                            // A covering live vote and two very low inner
                            // scores can corroborate a changing soundtrack.
                            double agreement=low && Math.max(left,right)<.10 ? .62 : .68;
                            if (right<ceiling && Math.abs(left-right)<.20 && similarity(x,y)>=agreement) {
                                t.observe(left);
                                t.observe(right);
                                t.quiet.add(new SpeakerTurn.Interval(a,b));
                            }
                        }
                    } finally {
                        if (x!=null) Arrays.fill(x,0f);
                        if (y!=null) Arrays.fill(y,0f);
                    }
                }
            }
            if (i==n) break;
        }
        return !t.quiet.isEmpty();
    }

    // A short continuation of a confirmed separate speaker still needs
    // its own votes. Test the front and end for an owner coming back.
    private void sequenceEnding(SpeakerTurn t,BooleanSupplier allow) {
        t.reason="uncertain";
        t.detail="endMismatch";
        t.shortCheck=true;
        shortChecks++;
        int n=t.frames, width=(3*n+3)/4;
        float[] full=null;
        try {
            for (int i=0;i<3;i++) {
                if (!allow.getAsBoolean()) { t.reason="incomplete"; return; }
                // Include a dedicated last-syllable check. Two long
                // overlapping windows can both miss a short owner reply.
                float[] v=timed(t,t.clip(i==2?n-Math.max(12,n/2):0,i==1?width:n),true);
                if (v==null) { t.reason="invalid"; return; }
                if (i==0) { full=v; compared++; }
                try {
                    double owner=match(v), other=sequence.agreement(v);
                    t.observe(owner);
                    if (owner>=.5) { t.reason="same"; t.detail="owner"; return; }
                    if (!(owner<.16 && other>=(i==0?.38:.28) && other-owner>=.33 &&
                        similarity(full,v)>=.65)) return;
                    if (i==0) t.backgroundMatch=other;
                } finally { if (i!=0) Arrays.fill(v,0f); }
            }
            if (!allow.getAsBoolean()) { t.reason="incomplete"; return; }
            t.detail="sequenceEnd";
            t.reason="tail";
            t.confirmed=true;
            changes++;
        } finally { if (full!=null) Arrays.fill(full,0f); }
    }

    private void checkPrelude(SpeakerTurn t,BooleanSupplier allow) {
        double power=0;
        for (float v:t.preceding) power+=v*v;
        double level=Math.sqrt(power/t.preceding.length);
        if (!(level>.003 && level<ownerLevel*.35 && t.level(0,t.frames)<level*5)) return;
        float[] full=null, end=null, prior=null;
        try {
            full=timed(t,t.clip(0,t.frames),true);
            if (full==null || !allow.getAsBoolean()) return;
            double score=match(full);
            t.observe(score);
            if (!(score<.20)) return;
            end=timed(t,t.clip(t.frames-Math.max(12,t.frames/2),t.frames),true);
            if (end==null || !allow.getAsBoolean()) return;
            double last=match(end);
            t.observe(last);
            if (!(last<.25 && similarity(full,end)>=.55)) return;
            prior=timed(t,t.preceding,true);
            if (prior==null || !allow.getAsBoolean()) return;
            double before=match(prior), bridge=similarity(prior,full);
            t.observe(before);
            if (!(before<.25 && bridge>=.30 && bridge-Math.max(before,score)>=.16)) return;
            t.backgroundMatch=bridge;
            t.confirmed=true;
            t.reason="tail";
            t.detail="pausePair";
        } finally {
            for (float[] v:new float[][]{full,end,prior}) if (v!=null) Arrays.fill(v,0f);
        }
    }

    // A soft interjection can start before the normal isolation interval.
    // Test the entire clip and both edges. This is evidence only: the editor
    // must still see the owner return and check the wording and the PC vote.
    private void checkInterlude(SpeakerTurn t, BooleanSupplier allow) {
        int n=t.frames, width=(3*n+3)/4;
        t.shortCheck=true;
        shortChecks++;
        t.reason="uncertain";
        t.detail="shortContrast";
        float[] full=null;
        try {
            for (int i=0;i<3;i++) {
                if (!allow.getAsBoolean()) { t.reason="busy"; return; }
                float[] v=timed(t,t.clip(i==2?n-width:0,i==1?width:n),true);
                if (v==null) return;
                try {
                    double score=match(v);
                    if (!Double.isFinite(score)) return;
                    t.observe(score);
                    if (i==0) compared++;
                    if (score>=.18 || (i>0 && !(similarity(full,v)>=.68))) return;
                    if (i==0) full=v;
                } finally { if (v!=full) Arrays.fill(v,0f); }
            }
            if (!allow.getAsBoolean()) { t.reason="busy"; return; }
            changes++;
            t.reason="interlude";
            t.confirmed=true;
        } finally { if (full!=null) Arrays.fill(full,0f); }
    }

    boolean compare(SpeakerTurn t, boolean filter, int gap, BooleanSupplier allow, String[] tokens, float[] times) {
        processed++;
        int before = changes;
        boolean isolated = gap >= ISOLATION_MS;
        // Below 1.28 s require a complete quiet tail as well as a long
        // preceding pause. Stopping mid-phrase must never create isolation.
        boolean bounded = t.frames >= SpeakerTurn.MIN_INSERT && t.length - t.end(t.frames) >= 24 * FRAME;
        boolean shortPauseVoice = t.frames < SpeakerTurn.WIDTH && (t.frames >= 40 || bounded) &&
            gap >= 768 && strongReference;
        float[] voice = null;
        try {
            if (failed || !allow.getAsBoolean()) { t.reason = "busy"; return false; }
            if (filter && mask!=null && strongReference && sequence.canEnd(t,gap,references()) &&
                t.level(0,t.frames)<ownerLevel*.65) {
                sequenceEnding(t,allow);
                return false;
            }
            if (filter && mask!=null && strongReference && compared>=3 && gap>=896 &&
                t.ending!=null && t.ending.speech().length==t.length && !t.incomplete && t.length<RATE) {
                checkEnding(t,allow);
                return false;
            }
            if (filter && mask!=null && strongReference && background[0]==null && references()>=2 && gap>=3456 &&
                t.pause!=null && t.pause.used==t.length && !t.incomplete && t.frames>=12 &&
                t.frames<SpeakerTurn.WIDTH && t.pause.audible()) {
                // A loud window could be the owner returning. Never let
                // the ordinary silence-based tail check override this veto.
                if (t.pause.quietSpeech(ownerLevel)) pauseVoice(t,allow);
                else { t.reason="uncertain"; t.detail="pauseMismatch"; }
                // No live exclusion. The editor checks the final frame,
                // wording and recoverability after all speech has arrived.
                return false;
            }
            if (t.frames < SpeakerTurn.WIDTH && !shortPauseVoice) {
                if (filter && mask!=null && strongReference && references()==3 && !t.incomplete &&
                    !t.stopped && gap>=384 && gap<1600 && t.frames>=12 &&
                    t.length>=22*FRAME && t.length<=68*FRAME && t.length-t.end(t.frames)>=3*FRAME &&
                    t.level(0,t.frames)<.55*ownerLevel) {
                    checkInterlude(t,allow);
                    return false;
                }
                if (filter && mask != null && strongReference && t.frames >= 12 && gap >= 1600 &&
                    t.length <= 3*RATE && !t.incomplete) {
                    boolean isolatedTail = references()>=2 && gap>=2304 && t.frames>=24 &&
                        t.length-t.end(t.frames)>=12*FRAME && t.level(0,t.frames)<.56*ownerLevel;
                    boolean checkPause=references()>=2 && gap>=2000 && t.frames>=24 &&
                        t.preceding!=null && t.level(0,t.frames)<.35*ownerLevel;
                    if (background[0]!=null || isolatedTail || checkPause)
                        return briefReply(t,allow,isolatedTail && background[0]==null,checkPause);
                }
                tooShort++;
                t.reason = "short";
                if (mask != null && strongReference)
                    t.detail = t.frames < 12 ? "brief" : gap < 1600 ? "nearby" : "noProfile";
                return false;
            }
            double score = Double.NaN;
            // With enough clean, covering live windows the first four
            // seconds need no extra inference. Never use this shortcut
            // for suspicious, incomplete or unconfirmed references.
            boolean completeLiveCheck = !t.enrolled && references() == 3 && !t.incomplete &&
                t.readings.size() >= 2 && t.low >= .60 && t.readings.get(0).start() == 0;
            if (completeLiveCheck) {
                finishWindows(t, allow);
                if (t.incomplete || !allow.getAsBoolean()) { t.reason = "incomplete"; return false; }
            }
            if (completeLiveCheck && !t.incomplete && t.low >= .60) {
                compared++;
                score = t.low;
            } else if (!t.enrolled) {
                voice = timed(t, t.clip(0, Math.min(125, t.frames)), false);
                boolean initial = reference == null;
                score = accept(voice);
                if (initial) {
                    strongReference = reference != null && t.frames * FRAME >= 2 * RATE;
                    if (mask != null && strongReference) {
                        ownerLevel = t.level(0,Math.min(125,t.frames));
                        float[] initialClip = t.clip(0,Math.min(125,t.frames));
                        try { mask.learn(initialClip,true); } finally { Arrays.fill(initialClip,0f); }
                    }
                    t.reason = reference == null ? "invalid" : "reference";
                    return false;
                }
                if (!Double.isFinite(score)) { t.reason = "invalid"; return false; }
                t.observe(score);
                if (!strongReference && score >= .75 && t.frames * FRAME >= 2 * RATE) {
                    Arrays.fill(reference, 0f);
                    reference = voice.clone();
                    strongReference = true;
                    ownerLevel = t.level(0,Math.min(125,t.frames));
                    if (mask != null) {
                        float[] primary = t.clip(0,Math.min(125,t.frames));
                        try { mask.learn(primary,true); } finally { Arrays.fill(primary,0f); }
                    }
                }
            }
            if (!completeLiveCheck) finishWindows(t, allow);
            if (filter && mask!=null && strongReference && tokens!=null && times!=null &&
                quietPassages(t,allow)) {
                if (before==changes) changes++;
                t.reason="partial";
                return false;
            }
            boolean checkedBoundary = !t.incomplete && filter && strongReference && t.low >= .55 && t.low < .62 &&
                t.high >= .73 && references() >= 2;
            if (checkedBoundary && !continuous(t,tokens,times,allow) && !t.incomplete) findInserts(t, gap, allow);
            boolean suspect = t.low < .55;
            if (suspect && before == changes) changes++;
            if (t.incomplete) { t.islands.clear(); t.reason = "incomplete"; return false; }
            if (!suspect) {
                if (voice != null && strongReference && t.frames >= 80 && t.low >= .56 &&
                    t.readings.size() >= 2 && similarity(reference,voice) >= .72) t.wholeLearned = remember(voice);
                t.detail = "";
                t.reason = t.enrolled ? "reference" : "same";
                return false;
            }
            if (!filter) { t.reason = "notice"; return false; }
            if (!strongReference) { t.reason = "weak"; return false; }
            if (mask != null && sequence.continues(t,voice,gap,references())) {
                t.reason="candidate";
                t.detail="sequence";
                t.confirmed=true;
                return true;
            }
            boolean continuation = mask != null && t.continuedBackground && voice != null && t.high < .50 &&
                (references() >= 2 && t.frames >= 65 && t.readings.size() >= 3 ||
                t.frames >= 50 && t.readings.size() >= 2 && matchesBackground(voice,voice,.68));
            boolean consistent = (isolated || continuation) && !t.enrolled && t.length <= 9 * RATE &&
                score < (shortPauseVoice ? (t.frames < 40 ? .43 : .48) : .51) && t.readings.size() >= 2;
            for (var r : t.readings) {
                if (!consistent(score, r.score(), r.agreement()) ||
                    shortPauseVoice && r.score() >= .49 ||
                    r.agreement() < (shortPauseVoice ? .86 : t.frames < 75 ? .80 : .72)) consistent = false;
            }
            if (consistent) {
                // Moderate disagreement alone is common for a restart in a
                // competing soundtrack. Never train the background on it.
                if (mask!=null && ownerLevel>0 && t.high>=.30 && t.level(0,t.frames)>=.50*ownerLevel &&
                    (voice==null || !matchesBackground(voice,voice,.68))) {
                    mixed++;
                    t.reason="uncertain";
                    t.detail="nearVoice";
                    return false;
                }
                t.reason = "candidate";
                if (mask != null && voice != null && t.high < .48 && t.readings.stream().allMatch(r -> r.agreement() >= .79)) {
                    t.confirmed = true;
                    rememberBackground(voice,true);
                }
                // Multiple very distant windows across a separate utterance
                // can confirm this clip without enrolling a new background.
                if (mask != null && isolated && gap >= 1800 && references() >= 2 && t.changes > 0 &&
                    t.readings.size() >= 3 && t.high < .22 && score < .22) t.confirmed = true;
                if (!isolated) t.detail = "soundtrack";
                return true;
            }
            // A long thinking pause can isolate a stranger whose voice is
            // consistent except for one *border* window. Never discard a
            // matching interior or the return of the owner at either end.
            if (gap >= 1500 && !t.enrolled && t.frames >= 75 && t.length <= 8 * RATE &&
                score < .43 && t.high < .55 && t.readings.size() >= 3) {
                int uncertain = 0;
                boolean agrees = true;
                for (var r : t.readings) {
                    if (r.agreement() < .80) agrees = false;
                    if (r.score() >= .48) {
                        if (r.start() != 0 && r.end() != t.frames) agrees = false;
                        uncertain++;
                    }
                }
                if (agrees && uncertain == 1) { t.reason = "candidate"; t.detail = "pause"; return true; }
            }
            if (!checkedBoundary && !continuous(t, tokens, times, allow)) {
                boolean tested = "transition".equals(t.detail);
                if (!t.incomplete && allow.getAsBoolean()) findInserts(t, gap, allow);
                if (tested && t.islands.isEmpty() && !t.incomplete) t.detail = "transition";
            }
            if (!t.islands.isEmpty()) t.detail = "";
            if (t.incomplete) t.islands.clear();
            if (t.islands.isEmpty()) mixed++;
            t.reason = t.incomplete ? "incomplete" : !t.islands.isEmpty() ? "partial" :
                t.high >= .55 ? "mixed" : !isolated ? "gap" : t.length > 9 * RATE ? "long" : "uncertain";
            return false;
        } catch (RuntimeException | LinkageError failure) {
            t.islands.clear();
            failed = true;
            t.reason = "invalid";
            return false;
        } finally {
            sequence.finish(t,voice,filter && mask!=null && strongReference && !failed,references());
            if (mask != null && !failed && !t.incomplete && !t.confirmed && t.other != null &&
                !"busy".equals(t.reason) && !"invalid".equals(t.reason)) rememberBackground(t.other,false);
            if (mask != null && !failed && !t.incomplete && t.localOwner != null && !t.wholeLearned &&
                ("mixed".equals(t.reason) || "partial".equals(t.reason) || "reference".equals(t.reason) ||
                "same".equals(t.reason)) && remember(t.localOwner)) {
                t.learned = true;
                learned++;
            }
            t.anchors = references();
            if (voice != null) Arrays.fill(voice, 0f);
            t.clear();
        }
    }

    double accept(float[] voice) {
        if (voice == null || !Double.isFinite(similarity(voice, voice))) return Double.NaN;
        if (reference == null) {
            reference = voice.clone();
            return Double.NaN;
        }
        double score = match(voice);
        if (!Double.isFinite(score)) return Double.NaN;
        compared++;
        if (score < .55) changes++;
        return score;
    }

    String referenceState() {
        if (failed) return "failed";
        if (reference == null) return "missing";
        return strongReference ? "ready" : "short";
    }

    int compared() { return failed ? -1 : compared; }
    int changes() { return changes; }
    int windows() { return windows; }
    int tooShort() { return tooShort; }
    int mixed() { return mixed; }
    int processed() { return processed; }
    int learned() { return learned; }
    int shortChecks() { return shortChecks; }
    int rechecks() { return rechecks; }
    int singleChecks() { return singleChecks; }

    void release() {
        sequence.clear();
        if (mask != null) mask.clear();
        if (reference != null) Arrays.fill(reference, 0f);
        reference = null;
        for (int i = 0; i < examples.length; i++) {
            if (examples[i] != null) Arrays.fill(examples[i], 0f);
            examples[i] = null;
        }
        for (int i = 0; i < background.length; i++) {
            if (background[i] != null) Arrays.fill(background[i],0f);
            background[i] = null;
        }
        nextBackground = 0;
        ownerLevel = 0;
        strongReference = false;
        if (extractor != null) extractor.release();
        extractor = null;
    }
}
