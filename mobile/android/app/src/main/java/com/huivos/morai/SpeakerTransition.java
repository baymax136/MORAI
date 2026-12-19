package com.huivos.morai;

import java.util.ArrayList;
import java.util.List;
import static com.huivos.morai.SpeechWindow.*;

// Candidate runs in a continuous soundtrack. No recognizer text is used to
// classify the speaker. Require a time boundary in addition to the change in
// voice, then verify both ends of the proposed run with separate embeddings.
final class SpeakerTransition {
    record Span(SpeakerTurn.Interval range, int first, int last, double confidence) {}
    private record Edge(int frame, int word, boolean language) {}

    private static int script(String token) {
        for (int i=0;i<token.length();i++) {
            char c=token.charAt(i);
            if (c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z') return 1;
            if (c >= '㐀' && c <= '鿿') return 2;
        }
        return 0;
    }

    static List<Span> candidates(SpeakerTurn t, String[] tokens, float[] times) {
        List<Span> result = new ArrayList<>();
        if (tokens == null || times == null || times.length != tokens.length ||
            times.length < 4 || times.length > 6000 || t.frames < 80 || !(t.high >= .65 && t.low < .62))
            return result;
        List<Edge> edges = new ArrayList<>();
        edges.add(new Edge(0,0,false));
        int first = -1, last = -1;
        for (int i = 0; i < tokens.length; i++) {
            if (tokens[i] == null || !Float.isFinite(times[i]) || times[i] < 0 ||
                times[i] * RATE > t.length + RATE || i > 0 && times[i] < times[i-1]) return result;
            if (tokens[i].codePoints().anyMatch(Character::isLetterOrDigit)) {
                if (first < 0) first = i;
                last = i;
            }
        }
        if (first < 0) return result;
        float delay = t.emissionDelay(times[first], times[last]);
        if (!Float.isFinite(delay)) return result;
        int count = 1, frame = 0, previousWord = first;
        float previous = times[first];
        boolean clause = false;
        for (int i = first + 1; i <= last; i++) {
            if (!tokens[i].codePoints().anyMatch(Character::isLetterOrDigit)) {
                clause |= tokens[i].matches(".*[，。！？；,!?;].*");
                continue;
            }
            float gap = times[i] - previous;
            // A recognizer can go quiet over the programme's soundtrack.
            // Such a long hiatus is useful only if two low windows agree.
            boolean languageEdge = script(tokens[previousWord]) + script(tokens[i]) == 3;
            if (clause && gap >= .21f || languageEdge && gap >= .27f || gap >= .44f && (gap <= 1f || t.changes > 0)) {
                int tick = (int)((times[i] - delay - Math.min(.16f, gap * .39f)) * RATE);
                while (frame < t.frames && t.start(frame) < tick) frame++;
                if (frame > 0 && frame < t.frames) edges.add(new Edge(frame,count,languageEdge));
                if (edges.size() > 96) return result;
            }
            count++;
            previousWord = i;
            previous = times[i];
            clause = false;
        }
        edges.add(new Edge(t.frames,count,false));
        for (int i = 0; i < edges.size() - 1; i++) {
            Edge left = edges.get(i);
            for (int j = i+1; j < edges.size() && j <= i+3; j++) {
                Edge right = edges.get(j);
                int a = left.frame, b = right.frame;
                if (b-a > 175 || right.word-left.word > 32) break;
                boolean edge = (a == 0 || b == t.frames) && b-a <= 60 && t.high >= .73;
                boolean bilingual = edge && (left.language || right.language);
                // The language change can fall one 32 ms frame before the
                // nominal edge. A short span still needs two distinct votes.
                int minimumFrames = bilingual ? 29 : edge ? 36 : 44;
                if (b-a < minimumFrames || right.word-left.word < 4 || t.enrolled && a < 100 ||
                    a == 0 && b == t.frames || t.end(b)-t.start(a) > 7*RATE) continue;
                boolean before = a == 0 || t.enrolled && a >= 100, after = b == t.frames;
                boolean main = false;
                int foreign = 0, covered = a;
                double minimum = 1;
                for (var r : t.readings) {
                    int center = (r.start()+r.end())/2;
                    if (r.score() >= .63 && center < a && a-center <= 76) before = true;
                    if (r.score() >= .63 && center >= b && center-b <= 76) after = true;
                    if (center < a || center >= b) continue;
                    int overlap = Math.min(b,r.end()) - Math.max(a,r.start());
                    if (r.score() >= (edge ? .62 : .57) && overlap >= .90 * (r.end()-r.start())) main = true;
                    if (r.score() < (edge ? .62 : .57) && overlap >= (bilingual ? Math.min(30,b-a) : 32)) {
                        if (r.start() - covered > 14) main = true;
                        minimum = Math.min(minimum,r.score());
                        covered = Math.max(covered,r.end());
                        foreign++;
                    }
                }
                if (!before || !after || main || foreign == 0 || covered < b-15 ||
                    (foreign == 1 && b-a > 65) || minimum >= (edge ? .62 : .52) || t.high - minimum < .19) continue;
                result.add(new Span(new SpeakerTurn.Interval(a,b),left.word,right.word-1,foreign - minimum));
            }
        }
        result.sort((a,b) -> Double.compare(b.confidence, a.confidence));
        return result;
    }
}
