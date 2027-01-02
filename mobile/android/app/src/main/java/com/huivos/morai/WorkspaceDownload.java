package com.huivos.morai;

import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.provider.DocumentsContract;
import android.webkit.CookieManager;
import androidx.core.content.ContextCompat;
import java.io.File;
import java.io.IOException;
import java.util.LinkedHashMap;
import java.util.UUID;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Job registry on the main thread. Never persist session tokens, cookies or identity keys here. */
final class WorkspaceDownload {
    private static final String STORE = "morai-workspace-jobs";
    static final LinkedHashMap<String, WorkspaceDownload> active = new LinkedHashMap<>();
    final Context app;
    final String id, origin, name;
    final File dir;
    final JSONObject profile;
    final JSONArray files;
    final boolean archive;
    private final JSONObject record;
    String state = "choosing";
    String cookie;
    Uri destination;
    volatile long loaded, total;
    Runnable interrupt;

    private WorkspaceDownload(Context context, JSONObject data, JSONObject profile) throws JSONException {
        app = context.getApplicationContext();
        record = data;
        this.profile = profile;
        id = data.getString("id");
        origin = data.getString("origin");
        name = data.getString("name");
        archive = data.getBoolean("archive");
        files = data.getJSONArray("files");
        dir = new File(app.getNoBackupFilesDir(), "workspace-" + id);
        loaded = data.optLong("loaded");
        total = data.optLong("total");
        if (data.has("uri")) destination = Uri.parse(data.getString("uri"));
    }

    static JSONObject read(Context app, String origin, String id) throws JSONException {
        if (!UUID.fromString(id).toString().equals(id)) throw new IllegalArgumentException();
        String value = app.getSharedPreferences(STORE, 0).getString(id, null);
        if (value == null) return null;
        JSONObject data = new JSONObject(value);
        if (!origin.equals(data.getString("origin"))) throw new SecurityException();
        return data;
    }

    static WorkspaceDownload prepare(Context context, String origin, JSONObject request) throws Exception {
        String id = request.getString("id");
        if (active.containsKey(id)) throw new IOException("该任务已在下载。");
        JSONObject prior = read(context, origin, id);
        boolean retry = request.getString("action").equals("retry");
        if (retry != (prior != null) || (retry && prior.has("savedId"))) throw new IOException("请从原电脑重新下载。");
        JSONObject profile = null;
        if (TaskNotificationBridge.APP_ORIGIN.equals(origin)) {
            profile = request.getJSONObject("profile");
            if (profile.getString("hostId").isEmpty() || profile.getString("hostPublicKey").isEmpty())
                throw new IOException("请先连接原电脑。");
        } else if (MoraiAndroid.directUri(origin) == null || request.optJSONObject("profile") != null) {
            throw new SecurityException();
        }
        String host = profile == null ? origin : profile.getString("hostId");
        String key = profile == null ? "" : profile.getString("hostPublicKey");
        JSONObject record = prior;
        if (retry) {
            if (!host.equals(prior.getString("host")) || !key.equals(prior.getString("key")))
                throw new IOException("请切回原电脑继续下载。");
        } else {
            JSONArray items = request.getJSONArray("files");
            boolean zip = request.optBoolean("archive");
            if (items.length() < 1 || items.length() >= 65535 || (!zip && items.length() != 1))
                throw new IOException("请选择需要下载的文件。");
            JSONArray files = new JSONArray();
            for (int i = 0; i < items.length(); i++) {
                JSONObject item = items.getJSONObject(i);
                String url = item.getString("url");
                if (!url.matches("/api/(?:agents/[\\w-]+/)?threads/[\\w-]+/file\\?path=[^&#]+&download=1"))
                    throw new IOException("工作区文件地址无效。");
                files.put(new JSONObject().put("url", url).put("relPath", item.optString("relPath"))
                    .put("size", item.optLong("size", -1)));
            }
            record = new JSONObject().put("id", id).put("origin", origin).put("host", host).put("key", key)
                .put("files", files).put("name", request.getString("name")).put("archive", zip);
        }
        var job = new WorkspaceDownload(context, record, profile);
        if (profile == null) job.cookie = CookieManager.getInstance().getCookie(origin + job.files.getJSONObject(0).getString("url"));
        active.put(id, job);
        return job;
    }

    boolean restart() { return record.optBoolean("restart"); }

    void checkpoint() {
        if (active.get(id) == this) persist("paused", null, false, null);
    }

    boolean canReuseDestination() {
        if (destination == null) return false;
        for (var permission : app.getContentResolver().getPersistedUriPermissions())
            if (permission.isWritePermission() && destination.equals(permission.getUri())) return true;
        return false;
    }

    void enqueue(Uri uri) {
        if (uri == null) {
            finish(record.has("state") ? "paused" : "cancelled", null, restart(), null);
            return;
        }
        try {
            if (destination != null && !uri.equals(destination)) {
                Uri previous = destination;
                WorkspaceDownloadService.disk.execute(() -> releaseEmpty(app, previous));
            }
            destination = uri;
            try { app.getContentResolver().takePersistableUriPermission(uri,
                Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION); }
            catch (SecurityException ignored) { }
            state = "queued";
            persist("paused", null, restart(), null);
            ContextCompat.startForegroundService(app, new Intent(app, WorkspaceDownloadService.class));
        } catch (RuntimeException error) {
            finish("paused", "请回到应用后继续下载。", restart(), null);
        }
    }

    private void persist(String status, String error, boolean restart, String savedId) {
        try {
            record.put("state", status).put("error", error).put("restart", restart)
                .put("uri", destination == null ? null : destination.toString())
                .put("loaded", loaded).put("total", total).put("savedId", savedId);
            app.getSharedPreferences(STORE, 0).edit().putString(id, record.toString()).apply();
        } catch (JSONException invalid) { throw new IllegalStateException(invalid); }
    }

    void finish(String status, String error, boolean restart, String savedId) {
        if (active.get(id) != this) return;
        active.remove(id);
        interrupt = null;
        state = status;
        if (savedId != null) {
            app.getSharedPreferences("morai-downloads", 0).edit().putString(savedId, destination.toString()).apply();
            try { app.getContentResolver().releasePersistableUriPermission(destination, Intent.FLAG_GRANT_WRITE_URI_PERMISSION); }
            catch (SecurityException ignored) { }
            destination = null;
        }
        persist(status, error, restart, savedId);
    }

    static JSONObject command(Context app, String origin, JSONObject request) throws Exception {
        String id = request.getString("id");
        String action = request.getString("action");
        var job = active.get(id);
        if (job != null) {
            if (!origin.equals(job.origin)) throw new SecurityException();
            if ("pause".equals(action)) job.pause();
            if (active.containsKey(id)) return new JSONObject().put("state", job.state)
                .put("loaded", job.loaded).put("total", job.total);
        }
        JSONObject data = read(app, origin, id);
        if (data == null) return new JSONObject().put("state", "missing");
        if ("forget".equals(action) || ("ack".equals(action) && ("done".equals(data.optString("state")) ||
            "cancelled".equals(data.optString("state"))))) {
            app.getSharedPreferences(STORE, 0).edit().remove(id).apply();
            var dir = new File(app.getNoBackupFilesDir(), "workspace-" + id);
            WorkspaceDownloadService.disk.execute(() -> {
                DownloadParts.clear(dir);
                if (data.has("uri")) releaseEmpty(app, Uri.parse(data.optString("uri")));
            });
        }
        return new JSONObject(data, new String[]{"state", "loaded", "total", "error", "restart", "savedId", "host"});
    }

    static void releaseEmpty(Context context, Uri uri) {
        var resolver = context.getContentResolver();
        try (var fd = resolver.openFileDescriptor(uri, "r")) {
            if (fd != null && fd.getStatSize() == 0) DocumentsContract.deleteDocument(resolver, uri);
        } catch (Exception ignored) { }
        try { resolver.releasePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION |
            Intent.FLAG_GRANT_WRITE_URI_PERMISSION); } catch (Exception ignored) { }
    }

    void pause() {
        if (state.equals("queued")) finish("paused", null, restart(), null);
        else if (state.equals("running") && interrupt != null) interrupt.run();
    }
}
