package com.huivos.morai;

import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.util.Base64;
import android.webkit.WebView;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.appcompat.app.AlertDialog;
import androidx.appcompat.app.AppCompatActivity;
import androidx.lifecycle.Lifecycle;
import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import java.io.File;
import java.io.IOException;
import java.util.Collections;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import org.json.JSONException;
import org.json.JSONObject;

// Both WebViews use the same private update record. Only a top-level document
// at the configured origin can talk to the bridge. It accepts bounded APK
// blocks, never a URL, Intent or filesystem path supplied by a page.
final class GroupUpdates {
    private static final String PREFS = "morai-update-group";
    private static final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final AppCompatActivity activity;
    private final SharedPreferences prefs;
    private final File file;
    private final ActivityResultLauncher<Intent> permission;
    private String installing;
    private AlertDialog dialog;
    private volatile boolean closed;
    private boolean pending;

    static boolean awaitingInstall(AppCompatActivity activity) {
        SharedPreferences prefs = activity.getSharedPreferences(PREFS, 0);
        // A disconnected phone must not lose its independent official checks
        // forever after an interrupted group download or installation.
        long elapsed = System.currentTimeMillis() - prefs.getLong("lastWork", 0);
        if (elapsed < 0 || elapsed > TimeUnit.HOURS.toMillis(6)) return false;
        return switch (prefs.getString("phase", "")) {
            case "receiving", "confirm", "installing", "checking" -> true;
            default -> false;
        };
    }

    GroupUpdates(AppCompatActivity activity, WebView view, String origin) {
        this.activity = activity;
        prefs = activity.getSharedPreferences(PREFS, 0);
        file = new File(activity.getCacheDir(), "morai-group.apk");
        permission = activity.registerForActivityResult(new ActivityResultContracts.StartActivityForResult(), result -> {
            String batch = installing;
            installing = null;
            if (batch == null || !batch.equals(saved("batch"))) return;
            if (activity.getPackageManager().canRequestPackageInstalls()) launch(batch);
            else phase("confirm", "请允许安装应用后再点安装。");
        });
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return;
        WebViewCompat.addWebMessageListener(view, "moraiGroupUpdates", Collections.singleton(origin),
            (web, message, sourceOrigin, mainFrame, reply) -> {
                if (!mainFrame || closed) return;
                String raw = message.getData();
                if (raw == null || raw.length() > 530000) return;
                try {
                    JSONObject data = new JSONObject(raw);
                    String request = data.getString("request");
                    if (!request.matches("[a-zA-Z0-9-]{1,60}")) return;
                    String action = data.getString("action");
                    String group = data.optString("group");
                    if (!group.matches("[a-f0-9]{64}") && !action.equals("probe")) return;
                    if (action.equals("status") || action.equals("probe")) {
                        try { send(reply, request, snapshot(group), null); }
                        catch (Exception error) { send(reply, request, new JSONObject(), "无法读取 Android 状态。"); }
                    } else if (!resumed()) send(reply, request, new JSONObject(), "请回到 MORAI 前台后继续。");
                    else if (action.equals("join") || action.equals("leave")) consent(reply, request, data);
                    else handle(reply, request, data);
                } catch (JSONException ignored) { }
            });
    }

    private boolean resumed() {
        return !closed && !activity.isFinishing() && activity.getLifecycle().getCurrentState().isAtLeast(Lifecycle.State.RESUMED);
    }

    private String saved(String key) { return prefs.getString(key, ""); }

    private JSONObject snapshot(String group) throws Exception {
        PackageInfo current = activity.getPackageManager().getPackageInfo(activity.getPackageName(), 0);
        boolean joined = !group.isEmpty() && group.equals(saved("group"));
        JSONObject result = new JSONObject().put("enrolled", !saved("group").isEmpty()).put("joined", joined)
            .put("name", Build.MODEL).put("version", current.versionName).put("code", AppUpdates.versionCode(current));
        if (joined) {
            result.put("phone", saved("phone")).put("batch", saved("batch")).put("phase", saved("phase"))
                .put("detail", saved("detail")).put("progress", prefs.getInt("progress", 0))
                .put("offset", file.length()).put("target", saved("version"))
                .put("prompted", prefs.getBoolean("prompted", false));
        }
        return result;
    }

    private void phase(String phase, String detail) {
        prefs.edit().putString("phase", phase).putString("detail", detail)
            .putLong("lastWork", System.currentTimeMillis()).apply();
    }

    private void send(JavaScriptReplyProxy reply, String id, JSONObject body, String error) {
        if (closed) return;
        try {
            if (error != null) body.put("error", error);
            reply.postMessage(body.put("request", id).toString());
        } catch (JSONException | RuntimeException ignored) { }
    }

    private void consent(JavaScriptReplyProxy reply, String id, JSONObject data) {
        if (pending || dialog != null && dialog.isShowing()) {
            send(reply, id, new JSONObject(), "请先完成当前请求。");
            return;
        }
        boolean join = data.optString("action").equals("join");
        boolean change = join && !saved("group").isEmpty() && !saved("group").equals(data.optString("group"));
        dialog = new AlertDialog.Builder(activity)
            .setTitle(change ? "改为接收这组设备的更新？" : join ? "此 Android 加入更新组？" : "此 Android 退出更新组？")
            .setMessage(join ? "打开 MORAI 并连到组内电脑后，会自动检查并接收同签名的安装包。安装仍需你确认。"
                : "停止接收这个组的更新，已安装的版本会保留。")
            .setPositiveButton(join ? "加入" : "退出", (d, w) -> handle(reply, id, data))
            .setNegativeButton("取消", (d, w) -> send(reply, id, new JSONObject(), "已取消。"))
            .setOnCancelListener(d -> send(reply, id, new JSONObject(), "已取消。"))
            .show();
    }

    private void handle(JavaScriptReplyProxy reply, String id, JSONObject data) {
        if (pending) { send(reply, id, new JSONObject(), "Android 正在处理上一项更新。"); return; }
        pending = true;
        worker.execute(() -> {
            String action = data.optString("action");
            String group = data.optString("group");
            String batch = data.optString("batch");
            try {
                if (closed) return;
                if (action.equals("join") && !group.equals(saved("group"))) {
                    file.delete();
                    prefs.edit().clear().putString("group", group).putString("phone", UUID.randomUUID().toString()).apply();
                }
                boolean joined = group.equals(saved("group")) && !group.isEmpty();
                if (action.equals("leave") && joined) {
                    prefs.edit().clear().apply();
                    file.delete();
                    joined = false;
                }
                if (joined && !batch.isEmpty()) {
                    if (!batch.matches("[a-f0-9-]{36}")) throw new IllegalArgumentException();
                    if (action.equals("sync")) sync(data, batch);
                    else if (batch.equals(saved("batch"))) {
                        if (action.equals("write")) write(data);
                        if (action.equals("prompt") && "confirm".equals(saved("phase"))) {
                            activity.runOnUiThread(() -> prompt(batch, data.optBoolean("manual")));
                        }
                    }
                }
                JSONObject result = snapshot(group);
                activity.runOnUiThread(() -> { pending = false; send(reply, id, result, null); });
            } catch (Exception error) {
                if (group.equals(saved("group")) && !batch.isEmpty() && batch.equals(saved("batch"))) {
                    phase("error", "下载或校验失败，请检查网络、签名和安装包后重试。");
                }
                activity.runOnUiThread(() -> { pending = false; send(reply, id, new JSONObject(), "Android 更新未完成，请重试。"); });
            }
        });
    }

    private void sync(JSONObject data, String batch) throws Exception {
        PackageInfo current = activity.getPackageManager().getPackageInfo(activity.getPackageName(), 0);
        String kind = data.getString("kind");
        if (!kind.equals("official") && !kind.equals("local")) throw new IllegalArgumentException();
        boolean fresh = !batch.equals(saved("batch"));
        if (fresh) {
            prefs.edit().putString("batch", batch).putString("phase", "waiting").putString("detail", "等待手机空闲")
                .putBoolean("prompted", false).putInt("progress", 0).remove("version").remove("code").apply();
        }
        String state = saved("phase");
        if (state.equals("done") || state.equals("skipped")) return;
        if (state.equals("confirm") || state.equals("installing")) {
            if (metadata().current(current.versionName, AppUpdates.versionCode(current))) {
                phase("done", "已安装 " + current.versionName);
                file.delete();
                return;
            }
            if (file.length() == prefs.getInt("size", 0)) {
                if (state.equals("installing") && resumed()) phase("confirm", "尚未安装，可再次确认。");
                return;
            }
        }
        if (state.equals("error") && !data.optBoolean("retry")) return;
        if (kind.equals("official")) {
            if (!data.optBoolean("idle")) return;
            phase("checking", "正在检查官网正式版");
            AndroidRelease latest = AppUpdates.latestOfficial();
            if (!latest.newerThan(current.versionName)) {
                file.delete();
                phase("done", "已是最新正式版");
                return;
            }
            phase("receiving", "下载官网 Android " + latest.version());
            String hash = AppUpdates.downloadOfficial(file, latest, percent -> prefs.edit().putInt("progress", percent).apply());
            PackageInfo archive = activity.getPackageManager().getPackageArchiveInfo(file.getAbsolutePath(), 0);
            if (archive == null) throw new IOException();
            save(new GroupApk(hash.toLowerCase(java.util.Locale.ROOT), (int) file.length(), latest.version(),
                Math.toIntExact(AppUpdates.versionCode(archive))));
            verify();
            return;
        }
        JSONObject apk = data.optJSONObject("apk");
        if (apk == null) {
            file.delete();
            phase("skipped", "本批无 Android 安装包");
            return;
        }
        GroupApk item = new GroupApk(apk.getString("id"), apk.getInt("size"), apk.getString("version"), apk.getInt("code"));
        if (item.current(current.versionName, AppUpdates.versionCode(current))) {
            file.delete();
            phase("done", "本机已是相同或更高版本");
            return;
        }
        if (item.code() <= AppUpdates.versionCode(current)) throw new IOException();
        if (!data.optBoolean("idle")) return;
        if (!item.sha().equals(saved("sha")) && file.exists() && !file.delete()) throw new IOException();
        save(item);
        int offset = item.resume(file);
        phase("receiving", "接收 Android " + item.version());
        prefs.edit().putInt("progress", percent(offset, item.size())).apply();
        if (offset == item.size()) verify();
    }

    private void save(GroupApk item) {
        prefs.edit().putString("sha", item.sha()).putInt("size", item.size())
            .putString("version", item.version()).putInt("code", item.code()).apply();
    }

    private GroupApk metadata() {
        return new GroupApk(saved("sha"), prefs.getInt("size", 0), saved("version"), prefs.getInt("code", 0));
    }

    private int percent(int offset, int size) { return (int) (offset * 100L / size); }

    private void write(JSONObject data) throws Exception {
        if (!"receiving".equals(saved("phase")) || !saved("sha").equals(data.getString("id"))) throw new IOException();
        GroupApk item = metadata();
        int offset = item.append(file, data.getInt("offset"), Base64.decode(data.getString("chunk"), Base64.NO_WRAP));
        prefs.edit().putInt("progress", percent(offset, item.size())).apply();
        if (offset == item.size()) verify();
    }

    private void verifiedFile() throws Exception {
        GroupApk item = metadata();
        item.verify(file);
        if (!AppUpdates.matches(activity, file, item.version(), item.code())) throw new IOException();
    }

    private void verify() throws Exception {
        try { verifiedFile(); }
        catch (Exception failure) { file.delete(); throw failure; }
        prefs.edit().putInt("progress", 100).putBoolean("prompted", false).apply();
        phase("confirm", "校验通过，等待确认安装");
    }

    private void prompt(String batch, boolean manual) {
        if (!resumed() || !batch.equals(saved("batch")) || dialog != null && dialog.isShowing() ||
                (!manual && prefs.getBoolean("prompted", false))) return;
        prefs.edit().putBoolean("prompted", true).apply();
        dialog = new AlertDialog.Builder(activity)
            .setTitle("安装 MORAI " + saved("version") + "？")
            .setMessage("更新组的 Android 安装包已通过校验。安装会重新打开应用，请先保存正在编辑的内容。")
            .setNegativeButton("稍后", null)
            .setPositiveButton("继续安装", (d, w) -> {
                if (!batch.equals(saved("batch"))) return;
                if (activity.getPackageManager().canRequestPackageInstalls()) launch(batch);
                else {
                    try {
                        installing = batch;
                        permission.launch(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                            Uri.parse("package:" + activity.getPackageName())));
                    } catch (RuntimeException e) {
                        installing = null;
                        phase("confirm", "请在系统设置中允许 MORAI 安装应用。");
                    }
                }
            }).show();
    }

    private void launch(String batch) {
        worker.execute(() -> {
            if (closed || !batch.equals(saved("batch"))) return;
            try {
                verifiedFile();
                activity.runOnUiThread(() -> {
                    if (!resumed() || !batch.equals(saved("batch"))) return;
                    try {
                        phase("installing", "等待 Android 系统完成安装");
                        AppUpdates.install(activity, file);
                    } catch (RuntimeException e) { phase("confirm", "未能打开安装程序，请重试。"); }
                });
            } catch (Exception error) {
                file.delete();
                phase("error", "安装包校验失败，请重新接收。");
            }
        });
    }

    void close() {
        closed = true;
        if (dialog != null) dialog.dismiss();
    }
}
