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

@CapacitorPlugin(name = "Morai", permissions = {
    @Permission(alias = "microphone", strings = { android.Manifest.permission.RECORD_AUDIO })
})
public class MoraiPlugin extends Plugin {
    private final DeviceDictation dictation = new DeviceDictation();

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
        getActivity().runOnUiThread(() -> dictation.start(getContext(), call));
    }

    @PluginMethod
    public void stopDictation(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            dictation.stop(call.getBoolean("cancel", false));
            call.resolve();
        });
    }

    @Override
    protected void handleOnPause() {
        dictation.stop(true);
        super.handleOnPause();
    }

    private final java.util.concurrent.ExecutorService probes = java.util.concurrent.Executors.newFixedThreadPool(2);

    @Override
    protected void handleOnDestroy() {
        dictation.stop(true);
        probes.shutdownNow();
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
        getActivity().startActivity(new Intent(getContext(), DirectActivity.class).setData(target));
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
        try {
            call.resolve(MoraiAndroid.request("https://morai.huivos.com", path, method, call.getString("body")));
        } catch (Exception ignored) { call.reject("暂时无法连接官方中继。"); }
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
