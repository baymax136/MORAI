package com.huivos.morai;

import static com.huivos.morai.SpeechModels.*;
import static com.huivos.morai.SpeechWindow.*;

import android.annotation.SuppressLint;
import android.app.ActivityManager;
import android.content.Context;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.os.Build;
import android.os.PowerManager;
import android.os.SystemClock;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.JSArray;
import com.getcapacitor.PluginCall;
import com.k2fsa.sherpa.onnx.*;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.Arrays;
import java.util.Locale;
import java.util.concurrent.*;
import java.util.function.Consumer;

// One AudioRecord and a single owner for each native handle. A slow second
// pass can drop a refinement, but never block capture or consume another turn.
final class PhoneRecognizer implements Runnable {
    private final Context context;
    private final SpeechModels models;
    private final PluginCall call;
    private final Consumer<JSObject> notify;
    private final Runnable finished;
    private final ThreadPoolExecutor corrections = new ThreadPoolExecutor(1, 1, 0, TimeUnit.MILLISECONDS,
        new ArrayBlockingQueue<>(5));
    private final SpeechWindow window = new SpeechWindow();
    private final SpeechFocus focus;
    private volatile boolean stopping, cancelled;
    private volatile boolean savePower;
    private boolean cooperate, refine, punctuate;
    private String modelKey;
    private boolean reusedModel;
    private volatile boolean prepared, bufferFull;
    private long setupMs;
    private final long requestedAt = SystemClock.elapsedRealtime();
    private volatile long micAt;
    private long inputSamples, onsetMs = -1, firstDecodeMs = -1;
    private final SpeechCadence cadence=new SpeechCadence();
    private OnlineRecognizerResult finalResult;
    private int index, utterances;
    private boolean livePcm;
    private boolean localPair;
    private SpeechSample sample;
    private final ByteBuffer outgoing = ByteBuffer.allocate((LEAD + 5 * FRAME) * 2).order(ByteOrder.LITTLE_ENDIAN);
    private String partial = "", hints = "";
    private long lastPreview, lastPowerCheck;
    private OnlineRecognizer online;
    private OnlineStream stream;
    private OfflineRecognizer offline;
    private OfflinePunctuation punctuation;
    private Vad detector;
    private SpeechSpeakerCheck speakers;
    private SpeakerMask mask;
    private PauseAudio idleVoices;
    private boolean background;
    private float[] bridge;
    private String bridgeText;
    private boolean filterSpeaker;
    private final JSArray filteredFrames = new JSArray(), speakerCuts = new JSArray(), speakerLog = new JSArray();
    private long speakerNanos;
    private SpeakerTurn turn;

    PhoneRecognizer(Context context, SpeechModels models, PluginCall call, Consumer<JSObject> notify, Runnable finished) {
        this.context = context;
        this.models = models;
        this.call = call;
        this.focus = new SpeechFocus(call.getString("focus", "standard"), "morai-lite".equals(call.getString("model")));
        this.notify = notify;
        this.finished = finished;
    }

    static boolean limited(Context context) {
        var manager = context.getSystemService(ActivityManager.class);
        var power = context.getSystemService(PowerManager.class);
        ActivityManager.MemoryInfo memory = new ActivityManager.MemoryInfo();
        manager.getMemoryInfo(memory);
        return manager.isLowRamDevice() || memory.lowMemory || memory.availMem < 1100L * 1024 * 1024
            || memory.totalMem < 4L * 1000 * 1000 * 1000 || Runtime.getRuntime().availableProcessors() < 4
            || power.isPowerSaveMode() || (Build.VERSION.SDK_INT >= 29 &&
                power.getCurrentThermalStatus() >= PowerManager.THERMAL_STATUS_MODERATE);
    }

    void stop(boolean cancel) {
        stopping = true;
        if (cancel) {
            cancelled = true;
            samplesIn.finish();
        }
    }

    private void emit(JSObject event) {
        if (!cancelled) notify.accept(event.put("id", call.getString("id")));
    }

    private Pack select() {
        savePower = limited(context);
        Pack pack = packFor(call.getString("model", "zipformer"));
        if (!models.ready(pack)) throw new IllegalStateException();
        if (pack == LITE) return pack;
        String mode = call.getString("mode", "fast");
        cooperate = ("paired".equals(mode) || "enhanced".equals(mode)) && call.getBoolean("share", false);
        livePcm = cooperate && call.getBoolean("livePcm", false);
        localPair = livePcm && "paired".equals(mode);
        if (localPair && call.getBoolean("speechSample",false)) {
            sample = new SpeechSample((offset, bytes) -> emit(new JSObject().put("type","sample")
                .put("offset",offset).put("audio",Base64.encodeToString(bytes,Base64.NO_WRAP))));
        }
        if (call.getBoolean("speakerCheck", false) && !savePower && models.ready(SPEAKER)) {
            speakers = new SpeechSpeakerCheck(models.path(SPEAKER, 0));
            filterSpeaker = call.getBoolean("speakerFilter", false);
            if (filterSpeaker && "strong".equals(focus.mode)) {
                mask = new SpeakerMask();
                speakers.enableFocus(mask);
            }
        }
        refine = "balanced".equals(mode) && models.ready(SENSE);
        punctuate = call.getBoolean("punctuate", true) && models.ready(PUNCT);
        return pack;
    }

    private static Pack packFor(String id) {
        return switch (id) {
            case "morai-lite" -> LITE;
            case "xasr160" -> FAST;
            case "xasr480" -> BALANCED;
            case "paraformer" -> PARA;
            default -> ZIP;
        };
    }

    private static String key(Pack pack, boolean low, boolean beam) {
        return pack.id() + (low ? ":1" : ":2") + (beam ? ":beam" : ":greedy");
    }

    static void warm(Context context, SpeechModels models, String id) {
        Pack pack = packFor(id);
        if (!pack.id().equals(id) || !models.engine.ready() || !models.ready(pack) || limited(context)) {
            models.recognizers.clear();
            return;
        }
        String cacheKey=key(pack,false,false);
        models.recognizers.warm(cacheKey, () -> {
            models.engine.load();
            if (limited(context)) return null;
            OnlineRecognizer ready = createOnline(models, pack, false, false);
            if (!models.recognizers.shouldPrime(cacheKey)) return ready;
            // Prime lazy kernels off the recording path. Never cache a stream
            // or pass the synthetic lead-in into an actual recording.
            try {
                OnlineStream empty = ready.createStream("");
                try {
                    empty.acceptWaveform(new float[RATE], RATE);
                    if (ready.isReady(empty)) ready.decode(empty);
                } finally { empty.release(); }
                return ready;
            } catch (RuntimeException | LinkageError error) {
                ready.release();
                throw error;
            }
        });
    }

    private static OnlineRecognizer createOnline(SpeechModels models, Pack pack, boolean savePower, boolean beam) {
        OnlineRecognizerConfig config = new OnlineRecognizerConfig();
        config.setEnableEndpoint(false);
        OnlineModelConfig model = config.getModelConfig();
        // X-ASR uses Zipformer2 metadata. Forcing the legacy model type fails inside JNI.
        if (!archived(pack) && pack != LITE) model.setModelType(pack.id());
        model.setModelingUnit("cjkchar");
        model.setProvider("cpu");
        model.setDebug(false);
        model.setTokens(models.path(pack, archived(pack) ? 4 : pack.files().length - 1));
        model.setNumThreads(savePower ? 1 : 2);
        if (pack == PARA) {
            model.getParaformer().setEncoder(models.path(PARA, 0));
            model.getParaformer().setDecoder(models.path(PARA, 1));
        } else {
            model.getTransducer().setEncoder(models.path(pack, 0));
            model.getTransducer().setDecoder(models.path(pack, 1));
            model.getTransducer().setJoiner(models.path(pack, 2));
        }
        if (beam) {
            config.setDecodingMethod("modified_beam_search");
            config.setMaxActivePaths(3);
            config.setHotwordsScore(1.5f);
        }
        return new OnlineRecognizer(null, config);
    }

    private void prepare(Pack pack) throws InterruptedException {
        if (pack == ZIP && !savePower) {
            var words = call.getArray("hotwords");
            var list = new java.util.ArrayList<String>();
            // X-ASR ships SentencePiece protobuf, not sherpa's text BPE vocabulary.
            // Its project terms are applied by the shared text and second-pass layers.
            for (int i = 0; words != null && i < Math.min(24, words.length()); i++) {
                String term = words.optString(i, "");
                if (term.matches("[一-龥]{2,10}|[A-Za-z]{2,24}")) list.add(term.toUpperCase(Locale.ROOT));
            }
            hints = String.join("/", list);
        }
        boolean beam = !hints.isEmpty();
        modelKey = key(pack, savePower, beam);
        online = models.recognizers.take(modelKey);
        reusedModel = online != null;
        if (!reusedModel) online = createOnline(models, pack, savePower, beam);
        stream = online.createStream(hints);
        if (pack != LITE && models.ready(VAD)) {
            VadModelConfig vad = new VadModelConfig();
            vad.setNumThreads(1);
            vad.getSileroVadModelConfig().setModel(models.path(VAD, 0));
            vad.getSileroVadModelConfig().setMinSilenceDuration(.12f);
            vad.getSileroVadModelConfig().setMinSpeechDuration("strong".equals(focus.mode) ? .064f : .1f);
            try { detector = new Vad(null, vad); }
            catch (RuntimeException ignored) { /* The energy detector stays active. */ }
        }
    }

    private String decode(float[] samples, boolean end) {
        stream.acceptWaveform(samples, RATE);
        if (end) stream.inputFinished();
        boolean advanced = false;
        while (!cancelled && online.isReady(stream)) {
            online.decode(stream);
            advanced = true;
        }
        // Decoders advance in chunks. Skip redundant JNI result copies on
        // intermediate frames, retaining every sample and every final result.
        if (!end && (!advanced || !cadence.preview(SystemClock.elapsedRealtime()-lastPreview,
            samplesIn.pendingMs(),savePower,firstDecodeMs<0))) return "";
        var result = online.getResult(stream);
        if (end) finalResult = result;
        String text = result.getText().trim();
        if (firstDecodeMs < 0 && !text.isEmpty()) {
            firstDecodeMs = SystemClock.elapsedRealtime() - micAt;
            cadence.firstInputMs=inputSamples*1000/RATE;
            cadence.firstQueueMs=samplesIn.pendingMs();
        }
        return text;
    }

    private void flushPcm() {
        if (outgoing.position() == 0) return;
        emit(new JSObject().put("type", "pcm").put("frame", index + 1)
            .put("audio", Base64.encodeToString(outgoing.array(), 0, outgoing.position(), Base64.NO_WRAP)));
        outgoing.clear();
    }

    // Copy only a due window to the single correction worker. The decoder
    // never blocks on CAM++, nor do we enqueue a backlog of old windows.
    private void collectSpeaker(float[] samples, float[] current) {
        if (speakers == null || savePower) return;
        if (idleVoices!=null) idleVoices.observe(current);
        if (turn == null) {
            turn = new SpeakerTurn();
            turn.continuedBackground = background && window.gapMs() < ISOLATION_MS;
            if (idleVoices!=null) {
                int lead=samples.length-current.length;
                if (window.gapMs()>=2000) turn.preceding=idleVoices.preceding(lead);
                turn.pause=idleVoices.begin(lead);
            }
        }
        if (turn.pause!=null && !turn.pause.append(current)) turn.pause=null;
        int end = turn.append(samples);
        if (end == 0 || cancelled || samplesIn.pendingMs() > 600 || !corrections.getQueue().isEmpty()) return;
        boolean enroll = !speakers.hasReference();
        if (enroll && end != 100) return;
        var segment = turn;
        float[] clip = segment.clip(enroll ? 0 : end - SpeakerTurn.WIDTH, end);
        try {
            corrections.execute(() -> {
                if (cancelled || savePower || samplesIn.pendingMs() > 900) Arrays.fill(clip, 0f);
                else speakers.probe(segment, clip, end, enroll);
            });
        } catch (RejectedExecutionException ignored) { Arrays.fill(clip, 0f); }
    }

    private void compareSpeaker(SpeakerTurn segment, int frame, int gap, String raw, OnlineRecognizerResult timing) {
        segment.frameId=frame;
        long deadline = SystemClock.elapsedRealtime() + (segment.pause != null || segment.ending != null ||
            segment.preceding!=null && segment.frames<SpeakerTurn.WIDTH ?
            (stopping ? 700 : 850) : (mask != null && !stopping ? 650 : 450));
        String[] tokens = timing == null ? null : timing.getTokens();
        float[] stamps = timing == null ? null : timing.getTimestamps();
        boolean exclude = speakers.compare(segment, filterSpeaker, gap, () ->
            !cancelled && !savePower && samplesIn.pendingMs() < 1500 && SystemClock.elapsedRealtime() < deadline,
            tokens, stamps);
        if (exclude) filteredFrames.put(frame);
        else if (!segment.islands.isEmpty() || !segment.quiet.isEmpty()) {
            var cuts = timing == null ? java.util.List.<SpeakerTurn.Cut>of() :
                segment.align(raw, tokens, stamps);
            if (cuts.isEmpty()) {
                segment.reason = "alignment";
                if (timing == null) segment.detail = "tokens";
            }
            if (!cuts.isEmpty() && !segment.transitions.isEmpty()) segment.detail = "soundtrack";
            for (var cut : cuts) speakerCuts.put(new JSObject().put("frame", frame)
                .put("quiet",segment.quietCuts.contains(cut))
                .put("transition", !segment.transitions.isEmpty())
                .put("start", cut.start()).put("end", cut.end()).put("independent", segment.independent.contains(cut)));
        }
        speakerNanos += segment.nanos;
        var detail = new JSObject().put("frame", frame).put("windows", segment.checks)
            .put("ms", Math.round(segment.nanos / 1e6)).put("reason", segment.reason)
            .put("anchors", segment.anchors).put("dense", segment.dense).put("gap", gap)
            .put("changes", segment.changes);
        if (segment.learned) detail.put("localOwner", true);
        if (segment.rechecks > 0) detail.put("rechecks", segment.rechecks);
        if (segment.single) detail.put("single", true);
        if (segment.shortCheck) detail.put("shortCheck", true);
        if (segment.confirmed) detail.put("confirmed", true);
        if (Double.isFinite(segment.backgroundMatch)) detail.put("backgroundMatch", Math.round(1000*segment.backgroundMatch));
        if (!segment.detail.isEmpty()) detail.put("detail", segment.detail);
        if (Double.isFinite(segment.low)) detail.put("min", Math.round(segment.low * 1000));
        if (Double.isFinite(segment.high)) detail.put("max", Math.round(segment.high * 1000));
        if (speakerLog.length() >= 32) speakerLog.remove(0);
        speakerLog.put(detail);
    }

    private void accept(float[] block) {
        long blockMs = inputSamples * 1000 / RATE;
        // Observe the raw level before gain control raises quiet room noise.
        if (firstDecodeMs<0) cadence.observe(block,blockMs);
        // VAD, phone recognition and both PC transports share this audio.
        focus.tracking(mask != null && !savePower && speakers.hasReference());
        focus.apply(block);
        boolean speech = false;
        if (detector != null) {
            detector.acceptWaveform(block);
            speech = detector.isSpeechDetected();
            while (!detector.empty()) detector.pop();
        }
        float[] samples = window.push(block, speech, detector != null, focus.nearSpeech());
        inputSamples += block.length;
        if (samples == null) {
            if (filterSpeaker && mask!=null && !savePower && speakers.hasReference()) {
                if (idleVoices==null) idleVoices=new PauseAudio();
                idleVoices.idle(focus.comparison(block));
            }
            return;
        }
        if (onsetMs < 0) onsetMs = blockMs;
        collectSpeaker(focus.comparison(samples),focus.comparison(block));
        // Both recognition paths hear the same enhanced signal. CAM++ and
        // the endpoint detector see the unmasked voice, including a return.
        if (mask != null && !savePower && samplesIn.pendingMs() < 600 && mask.apply(samples))
            window.replaceTail(samples);
        String raw = decode(samples, false);
        long now = SystemClock.elapsedRealtime();
        if (!raw.isEmpty() && !raw.equals(partial)) {
            partial = raw;
            lastPreview = now;
            emit(new JSObject().put("type", "partial").put("text", raw).put("gap", window.gapMs()));
        }
        if (livePcm) {
            for (float n : samples) outgoing.putShort((short) Math.round(n * 32768));
            if (outgoing.position() >= 5 * FRAME * 2) flushPcm();
        }
        if (bridge != null && window.sampleCount() >= RATE * 3 / 2) checkBridge();
        if (window.endpoint(filterSpeaker && !savePower, mask != null && turn != null && turn.away(), localPair && !savePower)) commit(false);
    }

    // Replay the two sides together on a separate local stream. Do not
    // prepend samples to either primary stream or send extra audio to the PC.
    private void checkBridge() {
        float[] prior = bridge;
        bridge = null;
        if (prior == null) return;
        float[] head = null;
        try {
            if (savePower || stopping || cancelled || samplesIn.pendingMs() > 320 ||
                window.gapMs() > 96 || window.sampleCount() < RATE / 2) return;
            head = window.head(RATE * 3 / 2);
            bridgeText = replay(prior,head);
        } finally {
            Arrays.fill(prior,0f);
            if (head != null) Arrays.fill(head,0f);
        }
    }

    private String replay(float[] prior, float[] head) {
        OnlineStream check = null;
        // Spend at most one pause on a replay and deduct pending live
        // audio. The microphone keeps recording into its own buffer.
        int limit = head == null ? 768 : 640;
        long deadline = SystemClock.elapsedRealtime() + limit - samplesIn.pendingMs();
        try {
            check = online.createStream(hints);
            if (head == null) check.acceptWaveform(new float[1920], RATE);
            check.acceptWaveform(prior, RATE);
            if (head != null) check.acceptWaveform(head, RATE);
            check.acceptWaveform(new float[13600], RATE);
            check.inputFinished();
            while (!cancelled && online.isReady(check)) {
                if (samplesIn.pendingMs() >= limit || SystemClock.elapsedRealtime() >= deadline) return null;
                online.decode(check);
            }
            if (!cancelled) {
                String text = online.getResult(check).getText().trim();
                if (!text.isEmpty() && text.length() <= 100) return text;
            }
        } catch (RuntimeException ignored) { /* A missed check must not stop dictation. */ }
        finally {
            if (check != null) check.release();
        }
        return null;
    }

    private void commit(boolean last) {
        if (!window.active() || cancelled) return;
        int quiet = window.trailingMs();
        long started = SystemClock.elapsedRealtime();
        if (livePcm) flushPcm();
        // Flush the model's lookahead even on a forced split or a short tail.
        String raw = decode(new float[Math.max(4800, 13600 - quiet * 16)], true);
        var segment = turn;
        turn = null;
        var timing = finalResult;
        finalResult = null;
        if (raw.isEmpty()) raw = partial;
        checkBridge();
        String boundary = last ? "stop" : window.boundary();
        background = "speaker".equals(boundary);
        boolean pendingComparison = false;
        if (!raw.isEmpty()) {
            if (segment!=null) segment.stopped=last;
            if (idleVoices!=null) {
                if (last && segment!=null) segment.ending=idleVoices.ending(segment.length);
                idleVoices.boundary();
            }
            utterances++;
            int frame = ++index;
            JSObject event = new JSObject().put("type", "final").put("text", raw)
                .put("boundary",boundary)
                .put("gap", window.gapMs()).put("frame", frame).put("quiet", quiet)
                // The microphone sample clock excludes decoder padding, network
                // latency and the time spent waiting for slow model loads.
                .put("audioStartMs", Math.max(0, inputSamples - window.sampleCount()) * 1000 / RATE)
                .put("audioEndMs", inputSamples * 1000 / RATE);
            if (bridgeText != null) event.put("bridge",bridgeText);
            if (!savePower && !cancelled && samplesIn.pendingMs() < 320 &&
                SpeechWindow.checkEnding(raw)) {
                float[] clip = window.endingAudio();
                try {
                    String heard = replay(clip,null);
                    event.put("tailCheck",heard == null ? "" : heard);
                } finally { Arrays.fill(clip,0f); }
            }
            if (!last && !savePower && quiet <= 96 && !"pause".equals(boundary))
                bridge = window.tail(RATE * 3 / 2);
            boolean canRevise = !savePower && samplesIn.pendingMs() < 1500;
            float[] audio = (cooperate && !livePcm) || (refine && canRevise) ? window.audio() : null;
            // PCM crosses the WebView bridge only for an explicitly paired session.
            if (cooperate && !livePcm) {
                ByteBuffer bytes = ByteBuffer.allocate(audio.length * 2).order(ByteOrder.LITTLE_ENDIAN);
                for (float n : audio) bytes.putShort((short) Math.round(n * 32768));
                event.put("audio", Base64.encodeToString(bytes.array(), Base64.NO_WRAP));
            }
            emit(event);
            if (canRevise && (refine || punctuate || speakers != null)) {
                String draft = raw;
                int gap = window.gapMs();
                try {
                    corrections.execute(() -> {
                        try {
                            if (refine || punctuate) revise(frame, draft, audio, started, quiet);
                            if (!cancelled && segment != null && corrections.getQueue().size() <= 1 && !limited(context))
                                compareSpeaker(segment, frame, gap, draft, timing);
                        } finally {
                            if (segment != null && segment.pause != null) segment.pause.clear();
                            if (segment != null && segment.ending != null) segment.ending.clear();
                            if (segment != null) segment.clearPrelude();
                        }
                    });
                    pendingComparison = true;
                } catch (RejectedExecutionException ignored) { emit(new JSObject().put("type", "limited")); }
            }
        } else if (livePcm) {
            emit(new JSObject().put("type", "discard").put("frame", ++index));
        }
        if (!pendingComparison && segment != null && segment.pause != null) segment.pause.clear();
        if (!pendingComparison && segment != null && segment.ending != null) segment.ending.clear();
        if (!pendingComparison && segment != null) segment.clearPrelude();
        partial = "";
        bridgeText = null;
        window.reset();
        if (!last) {
            stream.release();
            stream = online.createStream(hints);
        }
    }

    private String offlineText(float[] samples) {
        OfflineStream second = offline.createStream();
        try {
            second.acceptWaveform(samples, RATE);
            offline.decode(second);
            return offline.getResult(second).getText().trim();
        } finally { second.release(); }
    }

    // Only the correction worker accesses the second recognizer and punctuator.
    private void revise(int frame, String draft, float[] audio, long started, int quiet) {
        if (cancelled || limited(context)) return;
        String text = draft, replay = "";
        try {
            if (audio != null && refine) {
                if (offline == null) {
                    OfflineRecognizerConfig cfg = new OfflineRecognizerConfig();
                    var model = cfg.getModelConfig();
                    model.setNumThreads(1);
                    model.setDebug(false);
                    model.setTokens(models.path(SENSE, 1));
                    model.getSenseVoice().setModel(models.path(SENSE, 0));
                    model.getSenseVoice().setLanguage("auto");
                    model.getSenseVoice().setUseInverseTextNormalization(true);
                    offline = new OfflineRecognizer(null, cfg);
                }
                String result = offlineText(audio);
                if (!result.isEmpty()) text = result;
                if (!cancelled && !draft.equals(text) && draft.matches(".*(端口|超时|间隔|延迟|但是不要|更不要新|色[，,。]对).*")) {
                    // Re-decode the tail with different acoustic context. The
                    // shared text verifier still requires a unique matching value.
                    int keep = Math.min(10 * RATE, audio.length);
                    float[] tail = new float[keep + RATE / 2];
                    System.arraycopy(audio, audio.length - keep, tail, RATE / 4, keep);
                    replay = offlineText(tail);
                }
            }
            if (!cancelled && punctuate && !text.matches(".*[。！？!?]$")) {
                if (punctuation == null) {
                    OfflinePunctuationModelConfig cfg = new OfflinePunctuationModelConfig();
                    cfg.setCtTransformer(models.path(PUNCT, 0));
                    cfg.setNumThreads(1);
                    cfg.setDebug(false);
                    punctuation = new OfflinePunctuation(null, new OfflinePunctuationConfig(cfg));
                }
                text = punctuation.addPunctuation(text);
            }
            emit(new JSObject().put("type", "revision").put("frame", frame).put("text", text).put("replay", replay)
                .put("elapsed", SystemClock.elapsedRealtime() - started + quiet));
        } catch (RuntimeException | LinkageError ignored) {
            emit(new JSObject().put("type", "limited"));
        }
    }

    private final SpeechInputBuffer samplesIn = new SpeechInputBuffer();
    private volatile String micFailure;

    // A cold model load or a slow decode must not clip the first words or
    // prevent stop/pause from releasing the microphone. Never silently drop
    // older speech if a device cannot sustain real time.
    @SuppressLint("MissingPermission") // Checked by the plugin before starting.
    private void record() {
        AudioRecord mic = null;
        try {
            int channel = AudioFormat.CHANNEL_IN_MONO, encoding = AudioFormat.ENCODING_PCM_16BIT;
            int bytes = Math.max(RATE, AudioRecord.getMinBufferSize(RATE, channel, encoding));
            mic = new AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, RATE, channel, encoding, bytes);
            if (stopping) return;
            mic.startRecording();
            micAt = SystemClock.elapsedRealtime();
            if (mic.getRecordingState() != AudioRecord.RECORDSTATE_RECORDING) throw new IllegalStateException();
            emit(new JSObject().put("type", "ready").put("limited", savePower).put("refine", refine && !savePower));
            short[] block = new short[FRAME];
            boolean warned = false;
            while (!stopping) {
                int n = mic.read(block, 0, FRAME, AudioRecord.READ_BLOCKING);
                if (n <= 0) throw new IllegalStateException();
                if (!samplesIn.offer(block, n)) {
                    bufferFull = true;
                    emit(new JSObject().put("type", "captureLimit"));
                    break;
                }
                if (!warned && samplesIn.pendingMs() >= 1500) {
                    warned = true;
                    emit(new JSObject().put("type", "backlog").put("loading", !prepared));
                }
            }
        } catch (RuntimeException e) { micFailure = "手机麦克风不可用，请检查权限或关闭其他录音应用。"; }
        finally {
            samplesIn.finish();
            if (mic != null) {
                try { mic.stop(); } catch (RuntimeException ignored) {}
                mic.release();
            }
        }
    }

    private void capture(Pack pack) throws java.io.IOException {
        Thread reader = new Thread(this::record, "morai-microphone");
        long started = SystemClock.elapsedRealtime();
        reader.start();
        try {
            models.engine.load();
            if (cancelled) return;
            prepare(pack);
            setupMs = SystemClock.elapsedRealtime() - started;
            prepared = true;
            float[] block = new float[FRAME];
            boolean caughtUp = false;
            while (!cancelled) {
                int n = samplesIn.read(block);
                if (n == 0 || cancelled) break;
                if (sample != null) sample.append(block,n);
                accept(n == FRAME ? block : Arrays.copyOf(block, n));
                if (!caughtUp && !bufferFull && samplesIn.peakMs() >= 1500 && samplesIn.pendingMs() < 320) {
                    caughtUp = true;
                    emit(new JSObject().put("type", "caughtUp"));
                }
                long now = SystemClock.elapsedRealtime();
                if (!savePower && now - lastPowerCheck > 3000) {
                    lastPowerCheck = now;
                    if (limited(context)) {
                        savePower = true;
                        corrections.getQueue().clear();
                        emit(new JSObject().put("type", "limited"));
                    }
                }
            }
        } catch (InterruptedException e) {
            stop(true);
            Thread.currentThread().interrupt();
        } finally {
            stopping = true;
            try { reader.join(500); } catch (InterruptedException e) { Thread.currentThread().interrupt(); }
        }
    }

    @Override public void run() {
        String error = null;
        try {
            Pack pack = select();
            if (!stopping) capture(pack);
            if (online != null) commit(true);
            error = micFailure;
            if (sample != null && !cancelled && error == null) sample.flush();
        } catch (java.io.IOException failure) {
            error = failure.getMessage();
        } catch (RuntimeException | LinkageError failure) {
            error = online == null ? "手机语音模型无法加载，请检查下载或切换流式模型。" : "本机听写中断，请检查录音权限或切换模型。";
        } finally {
            if (stream != null) stream.release();
            if (bridge != null) Arrays.fill(bridge,0f);
            if (online != null) {
                synchronized (models.recognizers) {
                    if (!cancelled && error == null && !savePower && !bufferFull && !limited(context)) {
                        models.recognizers.keep(modelKey, online);
                    } else online.release();
                }
            }
            if (detector != null) detector.release();
            if (cancelled) corrections.getQueue().clear();
            corrections.shutdown();
            // Never free native handles while their worker is inside decode().
            try {
                while (!corrections.awaitTermination(500, TimeUnit.MILLISECONDS)) {
                    if (cancelled) corrections.getQueue().clear();
                }
            } catch (InterruptedException e) { Thread.currentThread().interrupt(); }
            String reference = speakers != null && corrections.isTerminated() ? speakers.referenceState() : "unavailable";
            int anchors = speakers != null && corrections.isTerminated() ? speakers.references() : 0;
            if (corrections.isTerminated()) {
                if (idleVoices!=null) idleVoices.close();
                if (offline != null) offline.release();
                if (punctuation != null) punctuation.release();
                if (speakers != null) speakers.release();
            }
            finished.run();
            if (cancelled) call.reject("本机听写已停止。");
            else if (error != null) call.reject(error);
            else call.resolve(new JSObject().put("setupMs", setupMs).put("reusedModel", reusedModel)
                .put("sampleBytes",sample == null ? 0 : sample.bytes())
                .put("sampleTruncated",sample != null && sample.truncated())
                .put("peakMs", samplesIn.peakMs()).put("bufferFull", bufferFull).put("focus", focus.mode)
                .put("micMs", micAt - requestedAt).put("onsetMs", onsetMs).put("firstDecodeMs", firstDecodeMs)
                .put("sustainedMs",cadence.sustainedMs).put("firstInputMs",cadence.firstInputMs)
                .put("firstQueueMs",cadence.firstQueueMs).put("reducedPreviews",cadence.reducedPreviews)
                .put("filteredFrames", filteredFrames).put("speakerCuts", speakerCuts)
                .put("speakerLog", speakerLog).put("speakerMs", Math.round(speakerNanos / 1e6))
                .put("speakerMaskMs", mask == null ? 0 : mask.processedMs())
                .put("speakerReference", reference).put("speakerAnchors", anchors)
                .put("speakerLearned", speakers == null ? 0 : speakers.learned())
                .put("speakerRechecks", speakers == null ? 0 : speakers.rechecks())
                .put("speakerSingleChecks", speakers == null ? 0 : speakers.singleChecks())
                .put("speakerShortChecks", speakers == null ? 0 : speakers.shortChecks())
                .put("speakerWindows", speakers == null ? 0 : speakers.windows())
                .put("speakerShort", speakers == null ? 0 : speakers.tooShort())
                .put("speakerMixed", speakers == null ? 0 : speakers.mixed())
                .put("speakerSkipped", utterances - (speakers == null ? 0 : speakers.processed()))
                .put("speakerCompared", speakers == null ? -1 : speakers.compared())
                .put("speakerChanges", speakers == null ? 0 : speakers.changes()));
        }
    }
}
