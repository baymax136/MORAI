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

    void attach(WebView view, String origin, boolean relay) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return;
        WebViewCompat.addWebMessageListener(view, "moraiTaskNotifications", Collections.singleton(origin),
            (webView, message, sourceOrigin, isMainFrame, reply) -> {
                if (!isMainFrame || activity.isFinishing()) return;
                String text = message.getData();
                if (text == null || text.length() > 710000) return;
                try {
                    JSONObject data = new JSONObject(text);
                    switch (data.optString("action")) {
                        case "sound" -> saveSound(data);
                        case "permission" -> requestPermission(reply);
                        case "show" -> show(origin, relay, data);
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

    private void saveSound(JSONObject data) {
        String event = data.optString("event");
        String mode = data.optString("mode");
        if (!event.matches("complete|approval|error") || !mode.matches("jiang|tone|off|file")) return;
        java.io.File file = new java.io.File(activity.getFilesDir(), "task-" + event);
        if ("file".equals(mode)) {
            try {
                byte[] audio = android.util.Base64.decode(data.getString("data"), android.util.Base64.DEFAULT);
                if (audio.length == 0 || audio.length > 524288) return;
                try (java.io.FileOutputStream stream = new java.io.FileOutputStream(file)) { stream.write(audio); }
            } catch (Exception ignored) { return; }
        } else file.delete();
        activity.getSharedPreferences("morai-task-sounds", 0).edit().putString(event, mode).apply();
    }

    private void show(String origin, boolean relay, JSONObject data) throws JSONException {
        if (!manager.areNotificationsEnabled()) return;
        String event = data.optString("event");
        String detail = switch (event) {
            case "approval" -> "有一项操作等待你确认";
            case "complete" -> "一项任务已完成";
            case "error" -> "一项任务执行出错";
            default -> "";
        };
        if (detail.isEmpty()) return;
        JSONObject session = new JSONObject().put("agent", data.optString("agent")).put("thread", data.optString("thread"));
        if (relay) session.put("profile", new JSONObject().put("hostId", data.optString("relayHost")));
        Uri target = PetOverlaySource.conversationUri(session, Uri.parse(origin));
        if (target.getQueryParameter("thread") == null || relay && target.getQueryParameter("relayHost") == null) return;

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
            .setContentTitle("MORAI")
            .setContentText(detail)
            .setContentIntent(open)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setAutoCancel(true)
            .build();
        manager.notify(target.toString() + '#' + event, 0, notification);
    }
}
