package com.huivos.morai;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.media.AudioAttributes;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.speech.tts.Voice;
import android.webkit.WebView;
import androidx.appcompat.app.AlertDialog;
import androidx.appcompat.app.AppCompatActivity;
import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebMessageCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import java.util.Collections;
import java.util.Locale;
import java.util.Set;
import java.util.UUID;
import org.json.JSONException;
import org.json.JSONObject;

final class NativeSpeechBridge {
    private static final String MISSING_VOICE = "请在 Android 文字转语音设置中安装离线中文音色，再试一次。";
    private static final String SPEECH_FAILED = "Android 语音朗读失败，请检查系统语音设置后重试。";

    private record Request(String id, String utteranceId, String text, float speed,
                           boolean prompt, boolean reportRange, JavaScriptReplyProxy reply) {}

    private final AppCompatActivity activity;
    private final Handler main = new Handler(Looper.getMainLooper());
    private TextToSpeech engine;
    private int engineGeneration;
    private boolean engineReady;
    private boolean foreground;
    private Request active;
    private Runnable timeout;
    private AlertDialog installDialog;

    NativeSpeechBridge(AppCompatActivity activity) { this.activity = activity; }

    void attach(WebView view, String origin) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return;
        WebViewCompat.addWebMessageListener(view, "moraiNativeTts", Collections.singleton(origin),
            (webView, message, sourceOrigin, isMainFrame, reply) -> {
                if (!isMainFrame || webView.getUrl() == null || message.getType() != WebMessageCompat.TYPE_STRING) return;
                String path = Uri.parse(webView.getUrl()).getPath();
                if (!"/".equals(path) && !"/index.html".equals(path) && !"/settings".equals(path)) return;
                handleMessage(message.getData(), reply);
            });
    }

    private void handleMessage(String text, JavaScriptReplyProxy reply) {
        if (text == null || text.length() > 4096) return;
        try {
            JSONObject data = new JSONObject(text);
            String id = data.optString("id");
            if (id.isEmpty() || id.length() > 64) return;
            switch (data.optString("action")) {
                case "speak" -> {
                    String spoken = data.optString("text").trim();
                    double speed = data.optDouble("speed", 1.05);
                    if (spoken.isEmpty() || spoken.length() > 512 || !Double.isFinite(speed)) {
                        respond(reply, id, "error", "这段内容无法朗读。");
                    } else if (!foreground) {
                        respond(reply, id, "cancelled", null);
                    } else {
                        float rate = (float) Math.max(0.6, Math.min(1.8, speed));
                        speak(new Request(id, UUID.randomUUID().toString(), spoken, rate, data.optBoolean("prompt"), data.optBoolean("reportRange"), reply));
                    }
                }
                case "cancel" -> {
                    if (active != null && active.id().equals(id)) cancel();
                }
            }
        } catch (JSONException ignored) { }
    }

    void resume() { foreground = true; }

    void pause() {
        foreground = false;
        stop();
        releaseEngine();
    }

    void stop() {
        cancel();
        if (installDialog != null) installDialog.dismiss();
    }

    private void speak(Request request) {
        cancel();
        active = request;
        if (engineReady) {
            play(request);
            return;
        }
        scheduleTimeout(12_000, () -> {
            releaseEngine();
            finish("error", "Android 语音引擎启动超时，请重试。");
        });
        if (engine == null) {
            int generation = ++engineGeneration;
            engine = new TextToSpeech(activity.getApplicationContext(),
                status -> main.post(() -> onEngineReady(generation, status)));
        }
    }

    private void onEngineReady(int generation, int status) {
        if (generation != engineGeneration) return;
        if (status != TextToSpeech.SUCCESS) {
            releaseEngine();
            missingVoice();
            return;
        }
        engine.setAudioAttributes(new AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_MEDIA)
            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build());
        engine.setOnUtteranceProgressListener(new UtteranceProgressListener() {
            @Override public void onStart(String id) {}
            @Override public void onRangeStart(String id, int start, int end, int frame) {
                main.post(() -> {
                    if (active == null || !active.reportRange() || !active.utteranceId().equals(id)) return;
                    try {
                        active.reply().postMessage(new JSONObject().put("id", active.id())
                            .put("result", "range").put("start", start).toString());
                    } catch (JSONException ignored) { }
                });
            }
            @Override public void onDone(String id) { onResult(id, "done"); }
            @Override public void onStop(String id, boolean interrupted) { onResult(id, "cancelled"); }
            @Override public void onError(String id) { onError(id, TextToSpeech.ERROR); }
            @Override public void onError(String id, int error) {
                onResult(id, error == TextToSpeech.ERROR_NOT_INSTALLED_YET ? "missing" : "error");
            }
        });
        engineReady = true;
        if (active != null) play(active);
    }

    private void onResult(String utteranceId, String result) {
        main.post(() -> {
            if (active == null || !active.utteranceId().equals(utteranceId)) return;
            if ("missing".equals(result)) missingVoice();
            else finish(result, "error".equals(result) ? SPEECH_FAILED : null);
        });
    }

    private void play(Request request) {
        Voice voice = offlineChineseVoice(engine.getVoices());
        if (voice == null || engine.setVoice(voice) != TextToSpeech.SUCCESS) {
            missingVoice();
            return;
        }
        if (engine.setSpeechRate(request.speed()) != TextToSpeech.SUCCESS ||
            engine.speak(request.text(), TextToSpeech.QUEUE_FLUSH, null, request.utteranceId()) != TextToSpeech.SUCCESS) {
            finish("error", SPEECH_FAILED);
            return;
        }
        scheduleTimeout(30_000L + request.text().length() * 700L, () -> {
            finish("error", "Android 语音朗读超时，请重试。");
            engine.stop();
        });
    }

    private static Voice offlineChineseVoice(Set<Voice> voices) {
        if (voices == null) return null;
        Voice best = null;
        int bestPriority = 0;
        for (Voice voice : voices) {
            int priority = voicePriority(voice.getLocale(), voice.isNetworkConnectionRequired(), voice.getFeatures());
            if (priority > bestPriority || priority > 0 && priority == bestPriority && voice.getQuality() > best.getQuality()) {
                best = voice;
                bestPriority = priority;
            }
        }
        return best;
    }

    static int voicePriority(Locale locale, boolean requiresNetwork, Set<String> features) {
        if (requiresNetwork || features != null && features.contains(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED)) return 0;
        String language = locale.getLanguage();
        if (!"zh".equals(language) && !"cmn".equals(language)) return 0;
        return "CN".equals(locale.getCountry()) || "Hans".equals(locale.getScript()) ? 2 : 1;
    }

    private void missingVoice() {
        if (active == null) return;
        boolean prompt = active.prompt();
        String enginePackage = engine == null ? null : engine.getDefaultEngine();
        finish("missing", MISSING_VOICE);
        if (prompt && foreground && installDialog == null && !activity.isFinishing()) {
            installDialog = new AlertDialog.Builder(activity)
                .setTitle("安装离线中文音色")
                .setMessage("当前语音引擎没有可用的离线中文音色。请安装中文语音数据，或在系统设置中选择支持离线中文的语音引擎。")
                .setNegativeButton("稍后", null)
                .setPositiveButton("安装音色", (dialog, which) -> openVoiceSettings(enginePackage))
                .setOnDismissListener(dialog -> installDialog = null)
                .show();
        }
    }

    private void openVoiceSettings(String enginePackage) {
        cancel();
        releaseEngine();
        if (enginePackage != null && startActivity(new Intent(TextToSpeech.Engine.ACTION_INSTALL_TTS_DATA).setPackage(enginePackage))) return;
        if (!startActivity(new Intent("com.android.settings.TTS_SETTINGS"))) {
            startActivity(new Intent(Settings.ACTION_SETTINGS));
        }
    }

    private boolean startActivity(Intent intent) {
        try {
            activity.startActivity(intent);
            return true;
        } catch (ActivityNotFoundException | SecurityException ignored) {
            return false;
        }
    }

    private void scheduleTimeout(long millis, Runnable task) {
        if (timeout != null) main.removeCallbacks(timeout);
        timeout = task;
        main.postDelayed(task, millis);
    }

    private void cancel() {
        if (active == null) return;
        finish("cancelled", null);
        if (engineReady) engine.stop();
    }

    private void finish(String result, String error) {
        if (timeout != null) main.removeCallbacks(timeout);
        timeout = null;
        Request request = active;
        active = null;
        if (request != null) respond(request.reply(), request.id(), result, error);
    }

    private void releaseEngine() {
        engineGeneration++;
        engineReady = false;
        if (engine != null) {
            engine.shutdown();
            engine = null;
        }
    }

    private static void respond(JavaScriptReplyProxy reply, String id, String result, String error) {
        try {
            reply.postMessage(new JSONObject().put("id", id).put("result", result).put("error", error).toString());
        } catch (JSONException ignored) { }
    }
}
