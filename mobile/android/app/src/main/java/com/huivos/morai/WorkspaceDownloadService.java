package com.huivos.morai;

import android.app.*;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.*;
import android.util.Base64;
import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;
import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebViewFeature;
import java.io.*;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;
import org.json.JSONObject;

public final class WorkspaceDownloadService extends Service {
    static final ExecutorService disk = Executors.newSingleThreadExecutor();
    private static final String CHANNEL = "morai-workspace-downloads";
    private static final int NOTICE = 9264;
    private static final long STARTUP_MS = 12_000;
    private static final long IDLE_MS = 180_000;
    private final Handler main = new Handler(Looper.getMainLooper());
    private PowerManager.WakeLock wake;
    private Transfer current;
    private boolean foreground;

    @Override public void onCreate() {
        super.onCreate();
        getSystemService(NotificationManager.class).createNotificationChannel(new NotificationChannel(
            CHANNEL, "工作区文件下载", NotificationManager.IMPORTANCE_LOW));
        wake = getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "MORAI:download");
        wake.setReferenceCounted(false);
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        String pause = intent == null ? null : intent.getStringExtra("pause");
        if (pause != null) {
            var job = WorkspaceDownload.active.get(pause);
            if (job != null) job.pause();
        }
        if (!foreground) {
            try {
                ServiceCompat.startForeground(this, NOTICE, notification(null), ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
                foreground = true;
                main.post(this::tick);
            } catch (RuntimeException denied) {
                stopDownloads("系统暂时无法启动后台下载，请回到应用后继续。");
                return START_NOT_STICKY;
            }
        }
        next();
        return START_NOT_STICKY;
    }

    private Notification notification(WorkspaceDownload job) {
        var open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class),
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        var builder = new NotificationCompat.Builder(this, CHANNEL).setSmallIcon(R.drawable.ic_reminder)
            .setContentTitle("MORAI 文件下载").setContentIntent(open).setOngoing(true).setSilent(true)
            .setOnlyAlertOnce(true).setCategory(NotificationCompat.CATEGORY_PROGRESS);
        if (job != null) {
            long total = job.total;
            int percent = total <= 0 ? 0 : (int) Math.min(100, job.loaded * 100 / total);
            boolean saving = job.state.equals("saving");
            String label = saving ? "正在保存" : total > 0 ? percent + "%" : "正在下载";
            builder.setContentText(label + " · " + job.name).setProgress(100, percent, total <= 0 || saving);
            if (!saving) {
                var pause = PendingIntent.getService(this, job.id.hashCode(),
                    new Intent(this, WorkspaceDownloadService.class).putExtra("pause", job.id),
                    PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
                builder.addAction(0, "暂停", pause);
            }
        }
        return builder.build();
    }

    private void tick() {
        if (!foreground) return;
        Transfer transfer = current;
        if (transfer != null) {
            long now = SystemClock.elapsedRealtime();
            if (!transfer.contacted && now - transfer.lastActivity > STARTUP_MS) {
                transfer.connectionLost();
                if (foreground) main.post(this::tick);
                return;
            }
            if (!transfer.job.state.equals("saving") && now - transfer.lastActivity > IDLE_MS) {
                transfer.stop("failed", "连接超时，请继续下载。", false);
                if (foreground) main.post(this::tick);
                return;
            }
            if (now - transfer.lastCheckpoint > 15000 && transfer.started) {
                transfer.lastCheckpoint = now;
                transfer.job.checkpoint();
            }
            try { getSystemService(NotificationManager.class).notify(NOTICE, notification(transfer.job)); }
            catch (SecurityException ignored) { /* The in-app download panel remains available. */ }
            if (!wake.isHeld()) wake.acquire(10 * 60_000L);
        }
        main.postDelayed(this::tick, 1000);
    }

    private void next() {
        if (current != null || !foreground) return;
        for (WorkspaceDownload job : WorkspaceDownload.active.values()) {
            if (!job.state.equals("queued")) continue;
            current = new Transfer(job);
            current.start();
            return;
        }
        release();
        stopSelf();
    }

    private final class Transfer implements WorkspaceDownloadView.Receiver {
        final WorkspaceDownload job;
        WorkspaceDownloadView view;
        long lastActivity;
        long lastCheckpoint;
        boolean contacted, retriedStartup;
        boolean started;
        volatile boolean stopped;
        // These fields belong to the disk executor.
        DownloadParts.Part[] parts;
        DownloadParts.Part writing;
        String[] paths;

        Transfer(WorkspaceDownload job) { this.job = job; }

        void start() {
            job.state = "running";
            job.interrupt = () -> stop("paused", null, false);
            lastActivity = SystemClock.elapsedRealtime();
            try {
                view = new WorkspaceDownloadView(job, this);
                view.start();
            } catch (RuntimeException error) { failed(); }
        }

        @Override public void failed() {
            WorkspaceDownloadView failedView = view;
            main.post(() -> {
                if (!stopped && current == this && view == failedView) connectionLost();
            });
        }

        private void connectionLost() {
            // Only replace a silent worker. Once ready arrives the disk executor
            // may already own a checkpoint or an open stream for this task.
            if (!contacted && !retriedStartup) {
                retriedStartup = true;
                closeView();
                start();
                return;
            }
            stop("failed", contacted ? "下载连接已关闭，可继续下载。" : "后台下载未能启动，请重试。", false);
        }

        @Override public void message(String json, byte[] bytes, JavaScriptReplyProxy reply) {
            if (stopped || current != this) return;
            contacted = true;
            lastActivity = SystemClock.elapsedRealtime();
            disk.execute(() -> {
                if (stopped) return;
                try {
                    String response = "{}";
                    if (bytes != null) write(bytes);
                    else {
                        var data = new JSONObject(json);
                        switch (data.getString("action")) {
                            case "ready" -> response = prepare().toString();
                            case "begin" -> {
                                if (writing != null) throw new IOException();
                                writing = parts[data.getInt("index")];
                                writing.begin(data.getLong("start"), data.getLong("length"), data.getString("tag"));
                                progress();
                            }
                            case "write" -> write(Base64.decode(data.getString("bytes"), Base64.DEFAULT));
                            case "end" -> {
                                if (writing != parts[data.getInt("index")]) throw new IOException();
                                writing.finish();
                                writing = null;
                                progress();
                            }
                            case "finish" -> { main.post(this::save); return; }
                            case "error" -> {
                                main.post(() -> stop("failed", data.optString("message"), data.optBoolean("restart")));
                                return;
                            }
                            default -> throw new IOException();
                        }
                    }
                    String result = response;
                    main.post(() -> {
                        if (stopped || current != this) return;
                        started = true;
                        reply.postMessage(result);
                    });
                } catch (Exception error) {
                    main.post(() -> stop("failed", "无法暂存文件，请检查可用空间后重试。", false));
                }
            });
        }

        private JSONObject prepare() throws Exception {
            if (job.restart()) {
                DownloadParts.clear(job.dir);
                if (job.dir.exists()) throw new IOException("无法重置下载。");
            }
            if (!job.dir.isDirectory() && !job.dir.mkdirs()) throw new IOException();
            parts = new DownloadParts.Part[job.files.length()];
            if (job.archive) paths = new String[parts.length];
            var files = new JSONArray();
            for (int i = 0; i < parts.length; i++) {
                var file = job.files.getJSONObject(i);
                if (paths != null) paths[i] = file.getString("relPath");
                var part = parts[i] = new DownloadParts.Part(job.dir, i);
                files.put(new JSONObject().put("url", file.getString("url")).put("offset", part.offset)
                    .put("length", part.length).put("tag", part.tag).put("complete", part.complete()));
            }
            progress();
            var config = new JSONObject().put("files", files)
                .put("binary", WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_ARRAY_BUFFER));
            if (job.profile != null) config.put("profile", job.profile).put("identity", MoraiAndroid.readIdentity(job.app));
            return config;
        }

        private void progress() {
            long count = 0, total = 0;
            boolean known = true;
            for (int i = 0; i < parts.length; i++) {
                count += parts[i].offset;
                long length = parts[i].length >= 0 ? parts[i].length : job.files.optJSONObject(i).optLong("size", -1);
                if (length < 0) known = false;
                total += length;
            }
            job.loaded = count;
            job.total = known ? total : 0;
        }

        private void write(byte[] bytes) throws IOException {
            writing.write(bytes);
            job.loaded += bytes.length;
        }

        private void save() {
            if (stopped || current != this) return;
            job.state = "saving";
            closeView();
            disk.execute(() -> {
                boolean writingDocument = false;
                try {
                    // A paused task may outlive the empty document it originally created.
                    // Never replace content the user has written to it in the meantime.
                    try (var input = getContentResolver().openFileDescriptor(job.destination, "r")) {
                        if (input != null && input.getStatSize() > 0) throw new IOException();
                    }
                    if (stopped) return;
                    try (var out = getContentResolver().openOutputStream(job.destination, "w")) {
                        if (out == null) throw new IOException();
                        writingDocument = true;
                        DownloadParts.publish(parts, paths, out, () -> stopped);
                    }
                } catch (Exception failure) {
                    if (writingDocument) {
                        try { android.provider.DocumentsContract.deleteDocument(getContentResolver(), job.destination); }
                        catch (Exception ignored) { }
                    }
                    main.post(() -> {
                        if (stopped) return;
                        var failed = job.destination;
                        job.destination = null;
                        disk.execute(() -> WorkspaceDownload.releaseEmpty(job.app, failed));
                        stop("failed", "保存失败，重试时可以重新选择保存位置。", false);
                    });
                    return;
                }
                main.post(() -> stop("done", null, false));
            });
        }

        private void closeView() {
            if (view != null) { view.destroy(); view = null; }
        }

        void stop(String state, String error, boolean restart) {
            if (stopped) return;
            stopped = true;
            closeView();
            boolean success = "done".equals(state);
            disk.execute(() -> {
                if (writing != null) try { writing.close(); } catch (IOException ignored) { }
                if (success) DownloadParts.clear(job.dir);
            });
            job.finish(state, error, restart || (!started && job.restart()), success ? UUID.randomUUID().toString() : null);
            current = null;
            next();
        }
    }

    private void release() {
        foreground = false;
        main.removeCallbacksAndMessages(null);
        if (wake.isHeld()) wake.release();
        stopForeground(STOP_FOREGROUND_REMOVE);
    }

    private void stopDownloads(String message) {
        release();
        if (current != null) current.stop("paused", message, false);
        for (var job : new java.util.ArrayList<>(WorkspaceDownload.active.values())) {
            if ("queued".equals(job.state)) job.finish("paused", message, job.restart(), null);
        }
        stopSelf();
    }

    @Override public void onTimeout(int startId, int fgsType) { stopDownloads("系统暂停了后台任务，请继续下载。"); }
    @Override public IBinder onBind(Intent intent) { return null; }
    @Override public void onDestroy() {
        if (foreground || current != null) stopDownloads("下载已暂停。");
        super.onDestroy();
    }
}
