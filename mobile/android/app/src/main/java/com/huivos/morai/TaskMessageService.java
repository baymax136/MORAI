package com.huivos.morai;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.webkit.WebView;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;
import java.util.WeakHashMap;

/** Reuse the authenticated WebViews. Relay keys and LAN sessions stay in their original contexts. */
public final class TaskMessageService extends Service {
    private static final String CHANNEL = "morai-message-sync";
    private static final WeakHashMap<WebView, String> watchers = new WeakHashMap<>();
    private final Handler handler = new Handler(Looper.getMainLooper());

    static void watch(WebView view, String origin) {
        Context app = view.getContext().getApplicationContext();
        if (!app.getSystemService(NotificationManager.class).areNotificationsEnabled()) {
            unwatch(view);
            return;
        }
        if (watchers.put(view, origin) != null) return;
        try {
            ContextCompat.startForegroundService(app, new Intent(app, TaskMessageService.class));
        } catch (IllegalStateException | SecurityException e) {
            // A background launch can be refused. The visible page retries on resume.
            watchers.remove(view);
        }
    }

    static void unwatch(WebView view) {
        if (watchers.remove(view) == null || !watchers.isEmpty()) return;
        Context app = view.getContext().getApplicationContext();
        app.stopService(new Intent(app, TaskMessageService.class));
    }

    @Override public void onCreate() {
        super.onCreate();
        NotificationManager manager = getSystemService(NotificationManager.class);
        manager.createNotificationChannel(new NotificationChannel(CHANNEL, "消息中心连接", NotificationManager.IMPORTANCE_LOW));
        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class),
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        startForeground(9261, new NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_reminder)
            .setContentTitle("MORAI 消息中心")
            .setContentText("正在接收各电脑的会话提醒")
            .setContentIntent(open).setSilent(true).setOngoing(true).build());
        handler.postDelayed(this::check, 15000);
    }

    private void check() {
        if (watchers.isEmpty() || !getSystemService(NotificationManager.class).areNotificationsEnabled()) {
            watchers.clear();
            stopSelf();
            return;
        }
        watchers.forEach((view, origin) -> {
            String url = view.getUrl();
            if (url == null) return;
            Uri uri = Uri.parse(url);
            if (uri.getHost() != null && origin.equals(MoraiAndroid.origin(uri))) {
                view.evaluateJavascript("window.dispatchEvent(new Event('morai:message-check'))", null);
            }
        });
        handler.postDelayed(this::check, 15000);
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) { return START_NOT_STICKY; }
    @Override public IBinder onBind(Intent intent) { return null; }
    @Override public void onDestroy() {
        handler.removeCallbacksAndMessages(null);
        super.onDestroy();
    }
}
