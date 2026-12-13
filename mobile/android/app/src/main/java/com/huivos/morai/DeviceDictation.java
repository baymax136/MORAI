package com.huivos.morai;

import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;

final class DeviceDictation {
    private final Handler handler = new Handler(Looper.getMainLooper());
    private SpeechRecognizer recognizer;
    private PluginCall pending;
    private final Runnable timeout = () -> finish(null, "本机听写超时，请重试。");

    static boolean available(Context context) {
        return Build.VERSION.SDK_INT >= 31 && SpeechRecognizer.isOnDeviceRecognitionAvailable(context);
    }

    void start(Context context, PluginCall call) {
        if (Build.VERSION.SDK_INT < 31 || !available(context)) {
            call.reject("设备不支持离线听写。");
            return;
        }
        stop(true);
        pending = call;
        try {
            recognizer = SpeechRecognizer.createOnDeviceSpeechRecognizer(context);
            recognizer.setRecognitionListener(new RecognitionListener() {
                public void onReadyForSpeech(Bundle params) {}
                public void onBeginningOfSpeech() {}
                public void onRmsChanged(float rms) {}
                public void onBufferReceived(byte[] data) {}
                public void onEndOfSpeech() {}
                public void onPartialResults(Bundle partial) {}
                public void onEvent(int type, Bundle params) {}
                public void onError(int code) {
                    if (pending == call) finish(null, code == SpeechRecognizer.ERROR_NO_MATCH ||
                        code == SpeechRecognizer.ERROR_SPEECH_TIMEOUT ? "没有听清，请再说一次。" :
                        "本机识别失败，请检查离线语音包或关闭本机听写（" + code + "）。");
                }
                public void onResults(Bundle result) {
                    if (pending != call) return;
                    var texts = result.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                    if (texts == null || texts.isEmpty()) finish(null, "未识别到语音。");
                    else finish(texts.get(0), null);
                }
            });
            Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                .putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true);
            handler.postDelayed(timeout, 60000);
            recognizer.startListening(intent);
        } catch (RuntimeException error) { finish(null, "无法启动本机听写，请检查系统语音服务。"); }
    }

    void stop(boolean cancel) {
        if (pending == null) return;
        if (cancel) finish(null, "听写已取消。");
        else {
            handler.removeCallbacks(timeout);
            handler.postDelayed(timeout, 8000);
            recognizer.stopListening();
        }
    }

    private void finish(String text, String error) {
        handler.removeCallbacks(timeout);
        PluginCall call = pending;
        pending = null;
        if (recognizer != null) recognizer.destroy();
        recognizer = null;
        if (call == null) return;
        if (error != null) call.reject(error);
        else call.resolve(new JSObject().put("text", text));
    }
}
