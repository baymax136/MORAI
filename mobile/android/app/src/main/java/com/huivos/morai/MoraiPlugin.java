package com.huivos.morai;

import android.content.Intent;
import android.net.Uri;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.PermissionState;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

@CapacitorPlugin(name = "Morai", permissions = {
    @Permission(alias = "microphone", strings = { android.Manifest.permission.RECORD_AUDIO })
})
public class MoraiPlugin extends Plugin {
    private final DeviceDictation dictation = new DeviceDictation();
    private SpeechModels models;
    private volatile PhoneRecognizer phone;
    private android.content.SharedPreferences speechPreferences;
    private static final String LOCAL_PACK="lastLocalPack";

    private final android.content.ComponentCallbacks2 memory = new android.content.ComponentCallbacks2() {
        @Override public void onConfigurationChanged(android.content.res.Configuration config) {}
        @Override public void onLowMemory() { models.recognizers.clear(); }
        @Override public void onTrimMemory(int level) {
            // UI_HIDDEN is an ordinary app switch. Other trim signals take priority.
            if (level != TRIM_MEMORY_UI_HIDDEN) models.recognizers.clear();
        }
    };

    @Override public void load() {
        models = SpeechModels.shared(getContext());
        speechPreferences=getContext().getSharedPreferences("morai-speech-start",android.content.Context.MODE_PRIVATE);
        getContext().getApplicationContext().registerComponentCallbacks(memory);
    }

    @PluginMethod public void warmSpeechModel(PluginCall call) {
        String id=call.getString("model", "");
        // Only a built-in pack name can survive a process restart. Never
        // persist microphone data, terms, session or remote connection IDs.
        if (!id.matches("xasr160|xasr480|zipformer|paraformer|morai-lite")) id="";
        if (!id.equals(speechPreferences.getString(LOCAL_PACK,"")))
            speechPreferences.edit().putString(LOCAL_PACK,id).apply();
        if (phone == null && !models.busy()) {
            PhoneRecognizer.warm(getContext().getApplicationContext(), models, id);
        }
        call.resolve();
    }

    @PluginMethod public void speechModels(PluginCall call) {
        call.resolve(models.status(getContext()).put("microphoneGranted",
            getPermissionState("microphone") == PermissionState.GRANTED));
    }

    @PluginMethod public void manageSpeechModel(PluginCall call) {
        if ("morai-lite".equals(call.getString("model")) && "install".equals(call.getString("action"))) {
            if (models.busy() || phone != null) {
                call.reject("请先结束听写或等待当前下载完成。");
                return;
            }
            Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                .setType("application/zip").putExtra(Intent.EXTRA_LOCAL_ONLY, true);
            try { startActivityForResult(call, intent, "liteSelected"); }
            catch (android.content.ActivityNotFoundException error) { call.reject("设备没有可用的文件选择器。"); }
            return;
        }
        models.manage(call, phone != null);
    }

    @com.getcapacitor.annotation.ActivityCallback
    private void liteSelected(PluginCall call, androidx.activity.result.ActivityResult result) {
        if (call == null) return;
        Uri uri = result.getData() == null ? null : result.getData().getData();
        if (result.getResultCode() != android.app.Activity.RESULT_OK || uri == null || !"content".equals(uri.getScheme())) {
            call.reject("已取消模型导入。");
            return;
        }
        models.importLite(call, phone != null, getContext().getApplicationContext(), uri);
    }

    @PluginMethod public void listenLocal(PluginCall call) {
        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            call.reject("请允许 MORAI 使用麦克风。");
            return;
        }
        if (phone != null || models.busy()) {
            call.reject("正在处理另一段语音或下载语音文件，请稍后重试。");
            return;
        }
        if (!models.engine.ready()) {
            call.reject("请在「安卓语音输入」下载离线语音引擎。");
            return;
        }
        phone = new PhoneRecognizer(getContext(), models, call,
            event -> notifyListeners("phoneSpeech", event), () -> phone = null);
        new Thread(phone, "morai-listen").start();
    }

    @PluginMethod
    public void dictationAvailable(PluginCall call) {
        call.resolve(new JSObject().put("available", DeviceDictation.available(getContext())));
    }

    @PluginMethod
    public void dictate(PluginCall call) {
        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            call.reject("请允许 MORAI 使用麦克风。");
            return;
        }
        getActivity().runOnUiThread(() -> dictation.start(getContext(), call, text ->
            notifyListeners("dictationPartial", new JSObject().put("id", call.getString("id")).put("text", text))));
    }

    @PluginMethod
    public void stopDictation(PluginCall call) {
        PhoneRecognizer session = phone;
        if (session != null) session.stop(call.getBoolean("cancel", false));
        getActivity().runOnUiThread(() -> {
            dictation.stop(call.getBoolean("cancel", false));
            call.resolve();
        });
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        if (models != null) {
            models.recognizers.background(false);
            // Start while the WebView reconnects. The page later confirms
            // or supersedes this choice. No permission dialog or recording.
            String pack=speechPreferences.getString(LOCAL_PACK,"");
            if (!pack.isEmpty() && phone==null && !models.busy() &&
                getPermissionState("microphone")==PermissionState.GRANTED)
                PhoneRecognizer.warm(getContext().getApplicationContext(),models,pack);
        }
    }

    @Override
    protected void handleOnPause() {
        PhoneRecognizer session = phone;
        if (session != null) session.stop(true);
        if (models != null) models.recognizers.background(true);
        dictation.stop(true);
        super.handleOnPause();
    }

    private final ExecutorService probes = Executors.newFixedThreadPool(2);
    // Keep both relay probes and long-lived subscriptions out of the snapshot queue.
    private final ExecutorService snapshots = Executors.newFixedThreadPool(24);
    private final ConcurrentHashMap<String, ActivityStream> streams = new ConcurrentHashMap<>();

    @Override
    protected void handleOnDestroy() {
        PhoneRecognizer session = phone;
        if (session != null) session.stop(true);
        if (models != null) {
            getContext().getApplicationContext().unregisterComponentCallbacks(memory);
            SpeechModels.release(models);
        }
        dictation.stop(true);
        probes.shutdownNow();
        snapshots.shutdownNow();
        for (ActivityStream stream : streams.values()) stream.close();
        streams.clear();
        super.handleOnDestroy();
    }

    @PluginMethod
    public void measureRelay(PluginCall call) {
        String origin = call.getString("origin", "");
        if (!"https://morai.huivos.com".equals(origin) && !"https://morai2.huivos.com".equals(origin)) {
            call.reject("仅支持官方中继测速。");
            return;
        }
        probes.execute(() -> {
            try {
                long start = android.os.SystemClock.elapsedRealtime();
                JSObject result = MoraiAndroid.request(origin, "/health", "GET", null);
                long elapsed = android.os.SystemClock.elapsedRealtime() - start;
                if (result.optInt("status") != 200 || !result.getJSONObject("data").optBoolean("ok")) {
                    call.reject("中继不可用");
                    return;
                }
                call.resolve(new JSObject().put("ms", Math.max(1L, elapsed)));
            } catch (Exception ignored) { call.reject("测速失败"); }
        });
    }

    @PluginMethod
    public void checkUpdate(PluginCall call) {
        ((MainActivity) getActivity()).checkUpdate();
        call.resolve();
    }

    @PluginMethod
    public void openPetSettings(PluginCall call) {
        ((MainActivity) getActivity()).openPetSettings();
        call.resolve();
    }

    @PluginMethod
    public void openDirect(PluginCall call) {
        Uri target = MoraiAndroid.directUri(call.getString("url", ""));
        if (target == null) {
            call.reject("请使用 HTTPS 或局域网 IP 地址连接电脑。");
            return;
        }
        getContext().getSharedPreferences("morai-direct", 0).edit().putBoolean(MoraiAndroid.origin(target), true).apply();
        getActivity().startActivity(new Intent(getContext(), DirectActivity.class).setData(target));
        call.resolve();
    }

    @PluginMethod
    public void directActivity(PluginCall call) {
        String origin = call.getString("origin", "");
        Uri target = MoraiAndroid.directUri(origin);
        if (target == null || !origin.equals(MoraiAndroid.origin(target)) ||
            !getContext().getSharedPreferences("morai-direct", 0).getBoolean(origin, false)) {
            call.reject("请先打开这台电脑。", "DIRECT_NOT_OPENED");
            return;
        }
        String id = call.getString("id", "");
        if (!id.isEmpty()) {
            if (!id.matches("[a-f0-9-]{36}") || (!streams.containsKey(origin) && streams.size() >= 24)) {
                call.reject("无法订阅会话动态。");
                return;
            }
            ActivityStream stream = new ActivityStream(id);
            ActivityStream previous = streams.put(origin, stream);
            if (previous != null) previous.close();
            new Thread(() -> {
                try {
                    stream.read(origin, data -> notifyListeners("activity:" + id, new JSObject().put("data", data)));
                } catch (Exception ignored) {
                    // End of stream and network errors both switch this computer back to polling.
                } finally {
                    streams.remove(origin, stream);
                    stream.close();
                    call.resolve();
                }
            }, "morai-activity").start();
            return;
        }
        snapshots.execute(() -> {
            try { call.resolve(MoraiAndroid.request(origin, "/api/activity", "GET", null)); }
            catch (Exception ignored) { call.reject("暂时无法连接电脑。"); }
        });
    }

    @PluginMethod
    public void stopDirectActivity(PluginCall call) {
        String origin = call.getString("origin", "");
        ActivityStream stream = streams.get(origin);
        if (stream != null && stream.id.equals(call.getString("id")) && streams.remove(origin, stream)) stream.close();
        call.resolve();
    }

    @PluginMethod
    public void relayRequest(PluginCall call) {
        String path = call.getString("path", "");
        String method = call.getString("method", "GET");
        if (!(method.equals("GET") && (path.equals("/api/relay/info") || path.equals("/api/account/online-hosts"))) &&
            !(method.equals("POST") && path.matches("/api/account/(login|register|logout)"))) {
            call.reject("此中继请求不受支持。");
            return;
        }
        probes.execute(() -> {
            try {
                call.resolve(MoraiAndroid.request("https://morai.huivos.com", path, method, call.getString("body")));
            } catch (Exception ignored) { call.reject("暂时无法连接官方中继。"); }
        });
    }

    @PluginMethod
    public void deviceVoice(PluginCall call) {
        String name = "voice:" + call.getString("machine", "");
        try {
            JSObject value = call.getObject("value");
            if (value != null) MoraiAndroid.writeSecret(getContext(), name, value);
            call.resolve(new JSObject().put("value", MoraiAndroid.readSecret(getContext(), name)));
        } catch (Exception ignored) { call.reject("无法读写本机语音设置。"); }
    }

    @PluginMethod
    public void readIdentity(PluginCall call) {
        try { call.resolve(new JSObject().put("value", MoraiAndroid.readIdentity(getContext()))); }
        catch (Exception ignored) { call.reject("无法读取加密设备密钥，请重新安装 MORAI 后配对。"); }
    }

    @PluginMethod
    public void writeIdentity(PluginCall call) {
        try {
            MoraiAndroid.writeIdentity(getContext(), call.getObject("value"));
            call.resolve();
        } catch (Exception ignored) { call.reject("设备密钥无法保存。"); }
    }
}
