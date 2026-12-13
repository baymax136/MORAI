package com.huivos.morai;

import android.content.Intent;
import android.net.Uri;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "Morai")
public class MoraiPlugin extends Plugin {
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
