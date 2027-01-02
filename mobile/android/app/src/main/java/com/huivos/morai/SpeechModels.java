package com.huivos.morai;

import android.content.Context;
import android.os.Build;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import java.io.*;
import java.net.URL;
import java.nio.file.Files;
import javax.net.ssl.HttpsURLConnection;
import java.security.MessageDigest;
import com.k2fsa.sherpa.onnx.OnlineRecognizer;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

// Model URLs, filenames and checksums are fixed in the APK, never supplied by a web page.
final class SpeechModels {
    record Asset(String name, long bytes, String sha) {}
    record Pack(String id, String title, String repo, String revision, Asset... files) {
        long bytes() {
            long size = 0;
            for (Asset file : files) size += file.bytes;
            return size;
        }
        String[] urls(Asset file) {
            if ("morai-lite".equals(id)) return new String[0];
            if (repo.isEmpty()) return new String[] {
                "https://github.com/k2-fsa/sherpa-onnx/releases/download/" +
                    ("speaker".equals(id) ? "speaker-recongition-models/" : "asr-models/") + file.name
            };
            String suffix = "/" + repo + "/resolve/" + revision + "/" + file.name;
            return new String[] {"https://hf-mirror.com" + suffix, "https://huggingface.co" + suffix};
        }
    }

    private static Pack xasr(int ms, int bytes, String digest) {
        return new Pack("xasr" + ms, "X-ASR 中英标点 · " + ms + " ms", "", "",
            new Asset("sherpa-onnx-x-asr-" + ms + "ms-streaming-zipformer-transducer-zh-en-punct-int8-2026-06-05.tar.bz2",
                bytes, digest));
    }
    static final Pack FAST = xasr(160, 133898007, "8a6fca056e1a342546edd78be4d50274e2c01898e7b8ae8fc336f6410319c399");
    static final Pack BALANCED = xasr(480, 133895136, "fa5f63d618e5a01526e275a358bb7772e403f84808a4769fba52cffd8160bf74");
    static boolean archived(Pack pack) { return pack == FAST || pack == BALANCED; }
    static final Pack ZIP = new Pack("zipformer", "Zipformer 中英流式", "csukuangfj/sherpa-onnx-streaming-zipformer-bilingual-zh-en-2023-02-20",
        "98590b7ed6443e77b714204da2757d75e1a642f4",
        new Asset("encoder-epoch-99-avg-1.int8.onnx", 181895032, "8fa764187a261844f859d7143ebaa563af5d10adfece4c18a8f414c88cba2a9b"),
        new Asset("decoder-epoch-99-avg-1.onnx", 13876452, "2e3b5ec371f8899ee6acd829fd753ba45772df57a91bdf37cde3136354e7db7d"),
        new Asset("joiner-epoch-99-avg-1.int8.onnx", 3228404, "1ed689c5ed19dbaa725d9d191bb4822b5f4855a39e1ffd28cbc1f340d25b2ee0"),
        new Asset("tokens.txt", 56317, "a8e0e4ec53810e433789b54a5c0134a7eaa2ffca595a6334d54c00da858841d3"));
    static final Pack PARA = new Pack("paraformer", "Paraformer 中英流式", "csukuangfj/sherpa-onnx-streaming-paraformer-bilingual-zh-en",
        "8e40c43232a1c5c66c82111efc5820d3accca11b",
        new Asset("encoder.int8.onnx", 165462184, "81a70226a8934e6ed92aa1d4fc486b428b5398e2f2619ed4897b7294cab90e9a"),
        new Asset("decoder.int8.onnx", 71664561, "f3cca9f77bb9d93c8fcbfb63ae617b6b1ee96818df3aa3b151c40658fe38594f"),
        new Asset("tokens.txt", 75756, "59aba8873a2ed1e122c25fee421e25f283b63290efbde85c1f01a853d83cb6e6"));
    static final Pack SENSE = new Pack("sensevoice", "SenseVoice 停顿精修", "csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17",
        "2365baeacb507f821a0c8120fcee3d484dba7a07",
        new Asset("model.int8.onnx", 239233841, "c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51"),
        new Asset("tokens.txt", 315894, "f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc"));
    static final Pack PUNCT = new Pack("punct", "CT-Transformer 中英标点", "ranger810/sherpa-onnx-punct-ct-transformer-zh-en-vocab272727-2024-04-12-int8",
        "5cccf43af83e4fc50d1d55b8410312e87709be70",
        new Asset("model.int8.onnx", 75519198, "65a3fb9f5ad7bfb96bf69e0dc4481df97f6ee60513c1d94ce981ba6effd524b1"));
    static final Pack VAD = new Pack("silero", "Silero 语音检测", "", "",
        new Asset("silero_vad.onnx", 643854, "9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6"));
    static final Pack SPEAKER = new Pack("speaker", "CAM++ 说话人比对（实验）", "", "",
        new Asset("3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx", 28281165, "53cab20ba8f2eb2f6e2d89ecc18e88ef3222169b61b4419cbc13666744a4574b"));
    static final Pack LITE = new Pack("morai-lite", "MORAI Lite · 普通话（实验）", "", "",
        java.util.Arrays.stream(LiteSignature.FILES)
            .map(f -> new Asset(f.name(), f.bytes(), f.sha())).toArray(Asset[]::new));
    static final Pack[] ALL = {BALANCED, FAST, LITE, ZIP, PARA, SENSE, PUNCT, VAD, SPEAKER};

    private final File root;
    final SpeechEngine engine;
    private final ScheduledExecutorService io = Executors.newSingleThreadScheduledExecutor();
    final SpeechModelCache<OnlineRecognizer> recognizers = new SpeechModelCache<>(io, model -> model.release());
    private final AtomicBoolean cancelled = new AtomicBoolean();
    private volatile String pending;
    private volatile long downloaded;
    private volatile HttpsURLConnection connection;

    private static SpeechModels shared;
    private static int clients;
    static synchronized SpeechModels shared(Context context) {
        if (shared == null) shared = new SpeechModels(context.getApplicationContext());
        clients++;
        return shared;
    }

    static synchronized void release(SpeechModels models) {
        if (models==shared && --clients==0) {
            shared=null;
            models.close();
        }
    }

    SpeechModels(Context context) {
        root = new File(context.getNoBackupFilesDir(), "speech-v1");
        engine = new SpeechEngine(root, android.os.Process.is64Bit()
            ? Build.SUPPORTED_64_BIT_ABIS : Build.SUPPORTED_32_BIT_ABIS);
    }
    private File file(Pack pack, Asset spec) { return new File(new File(root, pack.id), spec.name); }
    private File extracted(Pack pack) { return new File(new File(root, pack.id), pack.files[0].sha); }
    String path(Pack pack, int index) {
        return (archived(pack) ? new File(extracted(pack), SpeechPackArchive.FILES[index])
            : file(pack, pack.files[index])).getAbsolutePath();
    }
    boolean ready(Pack pack) {
        if (archived(pack)) return SpeechPackArchive.ready(extracted(pack));
        for (Asset spec : pack.files) if (file(pack, spec).length() != spec.bytes) return false;
        return true;
    }
    boolean busy() { return pending != null; }
    JSObject status(Context context) {
        JSArray list = new JSArray();
        for (Pack pack : ALL) {
            list.put(new JSObject().put("id", pack.id).put("title", pack.title)
                .put("bytes", pack.bytes()).put("installed", ready(pack)));
        }
        JSObject runtime = new JSObject().put("id", "engine").put("title", "离线语音引擎")
            .put("bytes", engine.bytes()).put("installed", engine.ready()).put("abi", engine.abi())
            .put("version", SpeechArchive.VERSION).put("supported", !engine.abi().isEmpty());
        String job = pending;
        return new JSObject().put("livePcm", true).put("voiceFocus", true).put("speakerFilter", true)
            .put("models", list).put("engine", runtime).put("busy", job == null ? "" : job)
            .put("received", downloaded).put("limited", PhoneRecognizer.limited(context));
    }
    synchronized void importLite(PluginCall call, boolean recording, Context context, android.net.Uri uri) {
        if (recording || pending != null) {
            call.reject("请先结束听写或等待当前下载完成。");
            return;
        }
        recognizers.clear();
        submit(call, LITE.id, () -> {
            LiteInstaller.install(context.getContentResolver().openInputStream(uri), new File(root, LITE.id),
                LiteSignature.FILES, cancelled::get, count -> downloaded += count);
        });
    }
    synchronized void manage(PluginCall call, boolean recording) {
        String action = call.getString("action", "");
        if ("cancel".equals(action)) {
            cancel();
            call.resolve();
            return;
        }
        if (recording || pending != null) {
            call.reject("请先结束听写或等待当前下载完成。");
            return;
        }
        String id = call.getString("model", "");
        if (!"install".equals(action) && !"delete".equals(action)) {
            call.reject("未知操作。");
            return;
        }
        recognizers.clear();
        if ("engine".equals(id)) {
            submit(call, id, () -> {
                if ("delete".equals(action)) engine.delete();
                else engine.install(cancelled::get, bytes -> downloaded = bytes);
            });
            return;
        }
        for (Pack pack : ALL) {
            if (!pack.id.equals(id)) continue;
            if (pack == LITE) {
                if ("delete".equals(action)) {
                    submit(call, id, () -> {
                        for (String suffix : new String[]{"", ".incoming", ".previous"})
                            LiteInstaller.clear(new File(root, LITE.id + suffix), LiteSignature.FILES);
                    });
                } else call.reject("请使用系统文件选择器导入 MORAI Lite。");
                return;
            }
            submit(call, id, () -> {
                if (archived(pack)) {
                    if ("delete".equals(action)) {
                        SpeechPackArchive.clear(extracted(pack));
                        SpeechPackArchive.clear(new File(extracted(pack).getPath() + ".part"));
                    } else if (ready(pack)) return;
                }
                for (Asset spec : pack.files) {
                    if ("delete".equals(action)) {
                        java.nio.file.Files.deleteIfExists(file(pack, spec).toPath());
                        java.nio.file.Files.deleteIfExists(partFile(pack, spec).toPath());
                    } else if (archived(pack)) {
                        File archive = file(pack, spec);
                        Files.deleteIfExists(archive.toPath());
                        if (root.getUsableSpace() < spec.bytes + (220L << 20)) throw new IOException("手机可用空间不足。");
                        try {
                            fetch(pack, spec);
                            SpeechPackArchive.install(archive, extracted(pack), cancelled::get);
                        } finally { Files.deleteIfExists(archive.toPath()); }
                    } else fetch(pack, spec);
                }
            });
            return;
        }
        call.reject("未知语音模型。");
    }
    private interface Job { void run() throws Exception; }
    private void submit(PluginCall call, String id, Job job) {
        downloaded = 0;
        cancelled.set(false);
        pending = id;
        io.execute(() -> {
            String error = null;
            try { job.run(); }
            catch (IOException e) { error = e.getMessage() == null ? "语音文件操作失败，请重试。" : e.getMessage(); }
            catch (Exception e) { error = "语音文件操作失败，请重试。"; }
            boolean stopped = cancelled.get();
            pending = null;
            if (stopped) call.reject("下载已取消。");
            else if (error != null) call.reject(error);
            else call.resolve();
        });
    }
    private File partFile(Pack pack, Asset spec) { return new File(file(pack, spec).getPath() + ".part"); }
    private void fetch(Pack pack, Asset spec) throws Exception {
        File out = file(pack, spec), part = partFile(pack, spec);
        if (out.length() == spec.bytes) { downloaded += spec.bytes; return; }
        if (cancelled.get()) throw new InterruptedIOException();
        if (!out.getParentFile().isDirectory() && !out.getParentFile().mkdirs()) throw new IOException("无法创建语音目录。");
        if (root.getUsableSpace() < spec.bytes + 32L * 1024 * 1024) throw new IOException("手机可用空间不足。");
        long start = downloaded;
        for (String address : pack.urls(spec)) {
            if (cancelled.get()) throw new InterruptedIOException();
            downloaded = start;
            HttpsURLConnection http = (HttpsURLConnection) new URL(address).openConnection();
            connection = http;
            http.setConnectTimeout(12000);
            http.setReadTimeout(20000);
            http.setRequestProperty("Accept-Encoding", "identity");
            try {
                if (http.getResponseCode() != 200) continue;
                MessageDigest hash = MessageDigest.getInstance("SHA-256");
                try (InputStream in = http.getInputStream(); FileOutputStream sink = new FileOutputStream(part)) {
                    byte[] block = new byte[65536];
                    for (int n; (n = in.read(block)) != -1;) {
                        if (cancelled.get() || downloaded - start + n > spec.bytes) throw new InterruptedIOException();
                        hash.update(block, 0, n);
                        sink.write(block, 0, n);
                        downloaded += n;
                    }
                }
                String hex = String.format(java.util.Locale.ROOT, "%064x", new java.math.BigInteger(1, hash.digest()));
                if (part.length() != spec.bytes || !spec.sha.equals(hex)) continue;
                if (!cancelled.get() && part.renameTo(out)) return;
            } catch (IOException ignored) { /* Try the other origin with a fresh digest. */ }
            finally {
                http.disconnect();
                connection = null;
                part.delete();
            }
        }
        throw new IOException("模型下载或校验失败，请检查网络后重试。");
    }
    private void cancel() {
        cancelled.set(true);
        engine.cancel();
        HttpsURLConnection http = connection;
        if (http != null) http.disconnect();
    }
    void close() {
        cancel();
        synchronized (recognizers) {
            recognizers.clear();
            io.shutdown();
        }
    }
}
