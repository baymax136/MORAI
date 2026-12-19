package com.huivos.morai;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.webkit.WebView;
import androidx.activity.ComponentActivity;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.core.app.NotificationCompat;
import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import java.util.Collections;
import org.json.JSONException;
import org.json.JSONObject;

final class TaskNotificationBridge {
    static final String APP_ORIGIN = "https://morai.localhost";
    private static final String CHANNEL = "morai-task-reminders-v2";
    private final ComponentActivity activity;
    private final NotificationManager manager;
    private final ActivityResultLauncher<String> permission;
    private JavaScriptReplyProxy permissionReply;

    TaskNotificationBridge(ComponentActivity activity) {
        this.activity = activity;
        manager = activity.getSystemService(NotificationManager.class);
        permission = activity.registerForActivityResult(new ActivityResultContracts.RequestPermission(), granted -> {
            JavaScriptReplyProxy reply = permissionReply;
            permissionReply = null;
            if (reply != null) reply.postMessage(granted && manager.areNotificationsEnabled() ? "granted" : "denied");
        });
    }

    static void foreground(WebView view) {
        if (view != null) view.evaluateJavascript("window.dispatchEvent(new Event('morai:foreground'))", null);
    }

    void attach(WebView view, String origin, boolean relay) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return;
        WebViewCompat.addWebMessageListener(view, "moraiPetSounds", Collections.singleton(origin),
            (webView, message, sourceOrigin, isMainFrame, reply) -> {
                String text = message.getData();
                if (!isMainFrame || activity.isFinishing() || text == null || text.length() > 4096) return;
                try {
                    JSONObject data = new JSONObject(text);
                    switch (data.optString("action")) {
                        case "settings" -> activity.startActivity(new Intent(activity, TaskSoundsActivity.class));
                        case "play" -> PetReminderSound.notifyOnce(activity, data);
                        case "init" -> {
                            var prefs = PetReminderSound.preferences(activity);
                            if (!prefs.contains("enabled")) prefs.edit().putBoolean("enabled", data.optBoolean("enabled", true)).apply();
                        }
                    }
                } catch (JSONException ignored) { }
            });
        WebViewCompat.addWebMessageListener(view, "moraiTaskNotifications", Collections.singleton(origin),
            (webView, message, sourceOrigin, isMainFrame, reply) -> {
                if (!isMainFrame || activity.isFinishing()) return;
                String text = message.getData();
                if (text == null || text.length() > 8192) return;
                try {
                    JSONObject data = new JSONObject(text);
                    switch (data.optString("action")) {
                        case "permission" -> requestPermission(reply);
                        case "watch" -> {
                            if (data.optBoolean("enabled")) TaskMessageService.watch(webView, origin);
                            else TaskMessageService.unwatch(webView);
                        }
                        case "show", "clear" -> show(origin, relay, data);
                    }
                } catch (JSONException ignored) { }
            });
    }

    private void requestPermission(JavaScriptReplyProxy reply) {
        if (Build.VERSION.SDK_INT >= 33 && activity.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            permissionReply = reply;
            permission.launch(Manifest.permission.POST_NOTIFICATIONS);
        } else {
            reply.postMessage(manager.areNotificationsEnabled() ? "granted" : "denied");
        }
    }

    private void show(String origin, boolean relay, JSONObject data) throws JSONException {
        String direct = data.optString("directOrigin");
        if (!direct.isEmpty() && relay) {
            Uri uri = MoraiAndroid.directUri(direct);
            if (uri == null || !direct.equals(MoraiAndroid.origin(uri)) ||
                !activity.getSharedPreferences("morai-direct", 0).getBoolean(direct, false)) return;
            origin = direct;
            relay = false;
        }
        if (!relay && !direct.isEmpty() && !direct.equals(origin)) return;
        String agent = data.optString("agent");
        String thread = data.optString("thread");
        JSONObject session = new JSONObject().put("agent", agent).put("thread", thread)
            .put("activity", data.optString("machine"));
        if (agent.equals("chatgpt")) session.put("mode", "chatgpt").put("chat", thread);
        if (relay) session.put("profile", new JSONObject().put("hostId", data.optString("relayHost")));
        Uri target = PetOverlaySource.conversationUri(session, Uri.parse(origin));
        if (target.getQueryParameter(agent.equals("chatgpt") ? "chat" : "thread") == null ||
            relay && target.getQueryParameter("relayHost") == null) return;
        String tag = target.toString();
        if (data.optString("action").equals("clear")) {
            manager.cancel(tag, 0);
            return;
        }
        if (!manager.areNotificationsEnabled()) return;
        String event = data.optString("event");
        String detail = switch (event) {
            case "approval" -> "待审批";
            case "question" -> "待回答";
            case "attention" -> "待确认";
            case "complete" -> "已完成";
            case "error" -> "执行出错";
            default -> "";
        };
        if (detail.isEmpty()) return;
        String machine = data.optString("machineName", "MORAI");
        String label = data.optString("agentLabel", agent);
        String title = data.optString("title", "会话提醒");

        NotificationChannel channel = new NotificationChannel(CHANNEL, "任务提醒", NotificationManager.IMPORTANCE_HIGH);
        channel.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
        channel.setSound(null, null);
        manager.createNotificationChannel(channel);

        Intent route = relay
            ? new Intent(activity, MainActivity.class).putExtra(PetOverlaySource.SESSION, session.toString())
            : new Intent(activity, DirectActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        route.setData(target);
        PendingIntent open = PendingIntent.getActivity(activity, 0, route, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification notification = new NotificationCompat.Builder(activity, CHANNEL)
            .setSmallIcon(R.drawable.ic_reminder)
            .setContentTitle(detail + " · " + title)
            .setContentText(machine + " · " + label)
            .setContentIntent(open)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setSilent(true)
            .setAutoCancel(true)
            .build();
        manager.notify(tag, 0, notification);
    }
}
