package com.huivos.morai;

import android.Manifest;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.webkit.WebView;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.appcompat.app.AlertDialog;
import androidx.appcompat.app.AppCompatActivity;
import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import java.util.Collections;

/** Direct mode has its own origin. Keep the Capacitor bridge, auth and keys
 * out of that origin. Only the foreground app page can request dictation. */
final class DirectVoice {
    private final AppCompatActivity host;
    private final WebView view;
    private final String origin;
    private final SpeechModels models;
    private final DeviceDictation system = new DeviceDictation();
    private final ActivityResultLauncher<String> permission;
    private final ActivityResultLauncher<String[]> archive;
    private volatile PhoneRecognizer phone;
    private Call asking, importing;
    private AlertDialog prompt;
    private boolean granted;
    private int generation;

    DirectVoice(AppCompatActivity activity, WebView page, String origin) {
        this.origin=origin;
        host=activity;
        view=page;
        models=SpeechModels.shared(activity);
        permission=activity.registerForActivityResult(new ActivityResultContracts.RequestPermission(), ok->{
            Call call=asking;
            asking=null;
            if(call==null || call.epoch!=generation) return;
            granted=ok;
            call.resolve(new JSObject().put("allowed",ok));
        });
        archive=activity.registerForActivityResult(new ActivityResultContracts.OpenDocument(),uri->{
            Call call=importing;
            importing=null;
            if(call==null || call.epoch!=generation) return;
            if(uri==null || !"content".equals(uri.getScheme())) call.reject("已取消模型导入。");
            else models.importLite(call,phone!=null,activity.getApplicationContext(),uri);
        });
        if(!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return;
        WebViewCompat.addWebMessageListener(view,"moraiDirectVoice",Collections.singleton(origin),(web,msg,source,main,reply)->{
            if(!main || !origin.equals(MoraiAndroid.origin(source)) || !entry()) return;
            String raw=msg.getData();
            if(raw==null || raw.length()>65536) return;
            try {
                JSObject data=new JSObject(raw);
                String id=data.getString("id","");
                if(!id.matches("[a-zA-Z0-9-]{1,60}")) return;
                Call call=new Call(data,reply,id);
                try { handle(call,data.getString("method","")); }
                catch(Exception e) { call.reject("手机语音服务暂不可用。"); }
            } catch(Exception ignored) {}
        });
    }
    private boolean entry() {
        if(host.isDestroyed() || host.isFinishing() || view.getUrl()==null) return false;
        Uri u=Uri.parse(view.getUrl());
        return origin.equals(MoraiAndroid.origin(u)) &&
            ("/".equals(u.getPath()) || "/index.html".equals(u.getPath()) || "/settings".equals(u.getPath()));
    }
    private boolean allowed() {
        return granted && host.checkSelfPermission(Manifest.permission.RECORD_AUDIO)==PackageManager.PERMISSION_GRANTED;
    }
    private final class Call extends PluginCall {
        final int epoch=generation;
        final JavaScriptReplyProxy reply;
        final String id;
        Call(JSObject data,JavaScriptReplyProxy reply,String id) {
            super(null,"Morai",id,"voice",data);
            this.reply=reply;this.id=id;
        }
        void send(String key,Object value) {
            String payload=new JSObject().put("id",id).put(key,value).toString();
            host.runOnUiThread(()->{ if(epoch==generation && entry()) reply.postMessage(payload); });
        }
        @Override public void resolve(JSObject result) { send("result",result); }
        @Override public void resolve() { resolve(new JSObject()); }
        @Override public void reject(String error) { send("error",error); }
    }
    private void handle(Call call,String method) {
        if(method.equals("status")) {
            call.resolve(models.status(host).put("microphoneGranted",allowed()));
        } else if(method.equals("available")) {
            call.resolve(new JSObject().put("available",DeviceDictation.available(host)));
        } else if(method.equals("stop")) {
            stop(call.getBoolean("cancel",false));call.resolve();
        } else if(!host.hasWindowFocus() || !host.getLifecycle().getCurrentState().isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED)) {
            call.reject("请先返回 MORAI。");
        } else if(method.equals("allow") || method.equals("manage")) {
            if(prompt!=null || asking!=null || importing!=null) {call.reject("请先处理上一个请求。");return;}
            if(method.equals("allow") && allowed()){call.resolve(new JSObject().put("allowed",true));return;}
            if(method.equals("manage") && "cancel".equals(call.getString("action"))) {models.manage(call,phone!=null);return;}
            boolean mic=method.equals("allow");
            String detail=mic ? "允许此直连页面在本次使用中请求手机听写？切到后台后会停止录音。开启电脑复核时会传输语音。" :
                "delete".equals(call.getString("action")) ? "确认移除手机上的语音模型？" : "确认在手机上安装语音组件？可能消耗流量。";
            prompt=new AlertDialog.Builder(host).setTitle("MORAI 手机语音").setMessage(origin+"\n"+detail)
                .setNegativeButton("取消",(d,w)->call.reject("已取消。"))
                .setOnCancelListener(d->call.reject("已取消。"))
                .setPositiveButton("允许",(d,w)->{
                    if(!entry() || call.epoch!=generation) return;
                    if(mic) {asking=call;permission.launch(Manifest.permission.RECORD_AUDIO);}
                    else if ("morai-lite".equals(call.getString("model")) && "install".equals(call.getString("action"))) {
                        importing=call;archive.launch(new String[]{"application/zip"});
                    } else models.manage(call,phone!=null);
                }).show();
            prompt.setOnDismissListener(d->prompt=null);
        } else if(!allowed()) {
            call.reject("请允许当前直连页面使用手机听写。");
        } else if(phone!=null || models.busy()) {
            call.reject("请先结束听写或等待下载完成。");
        } else if(method.equals("system")) {
            system.start(host,call,text->call.send("event",text));
        } else if(method.equals("listen") && models.engine.ready()) {
            phone=new PhoneRecognizer(host.getApplicationContext(),models,call,
                event->call.send("event",event),()->phone=null);
            new Thread(phone,"morai-direct-listen").start();
        } else call.reject("请先下载手机语音引擎。");
    }
    private void stop(boolean cancel) {
        if(phone!=null) phone.stop(cancel);
        system.stop(cancel);
    }
    void pause() { stop(true); granted=false; models.recognizers.background(true); }
    void resume() { models.recognizers.background(false); }
    void close() { reset(); SpeechModels.release(models); }
    void reset() {
        generation++;
        granted=false;
        if(prompt!=null) prompt.dismiss();
        stop(true);
    }
}
