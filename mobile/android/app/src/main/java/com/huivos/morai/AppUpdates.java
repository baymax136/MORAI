package com.huivos.morai;

import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.widget.ProgressBar;
import android.widget.Toast;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.appcompat.app.AlertDialog;
import androidx.core.content.FileProvider;
import androidx.lifecycle.Lifecycle;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Arrays;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.function.IntConsumer;
import androidx.appcompat.app.AppCompatActivity;

final class AppUpdates {
    private final MainActivity activity;
    private final SharedPreferences prefs;
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final ActivityResultLauncher<Intent> settings;
    private AndroidRelease awaitingPermission;
    private AlertDialog dialog;
    private Future<?> download;
    private boolean checking, manual;

    AppUpdates(MainActivity activity) {
        this.activity = activity;
        prefs = activity.getSharedPreferences("morai-updates", 0);
        settings = activity.registerForActivityResult(new ActivityResultContracts.StartActivityForResult(), result -> {
            AndroidRelease requested = awaitingPermission;
            awaitingPermission = null;
            if (requested == null) return;
            if (activity.getPackageManager().canRequestPackageInstalls()) download(requested);
            else toast("未允许安装，已取消更新。");
        });
    }

    private void toast(String message) {
        Toast.makeText(activity, message, Toast.LENGTH_SHORT).show();
    }

    void check(boolean userRequested) {
        if (activity.isDestroyed() || activity.isFinishing() || awaitingPermission != null ||
                download != null || (dialog != null && dialog.isShowing())) return;
        if (!userRequested && GroupUpdates.awaitingInstall(activity)) return;
        if (userRequested) {
            manual = true;
            toast("正在检查 MORAI 更新…");
        }
        if (checking) return;
        long elapsed = System.currentTimeMillis() - prefs.getLong("lastCheck", 0);
        if (!manual && elapsed >= 0 && elapsed < TimeUnit.HOURS.toMillis(6)) return;
        checking = true;
        worker.execute(() -> {
            try {
                String current = activity.getPackageManager().getPackageInfo(activity.getPackageName(), 0).versionName;
                AndroidRelease latest = latestOfficial();
                boolean newer = latest.newerThan(current);
                activity.runOnUiThread(() -> checked(current, newer ? latest : null));
            } catch (Exception error) {
                activity.runOnUiThread(() -> checked(null, null));
            }
        });
    }

    private void checked(String current, AndroidRelease latest) {
        checking = false;
        boolean requested = manual;
        manual = false;
        if (!requested && GroupUpdates.awaitingInstall(activity)) return;
        if (!activity.getLifecycle().getCurrentState().isAtLeast(Lifecycle.State.RESUMED) || activity.isFinishing()) return;
        if (current == null) {
            if (requested) toast("暂时无法检查更新，请稍后重试。");
            return;
        }
        long now = System.currentTimeMillis();
        prefs.edit().putLong("lastCheck", now).apply();
        if (latest == null) {
            if (requested) toast("当前版本 " + current + " 已是最新版本。");
            return;
        }
        if (!requested && latest.version().equals(prefs.getString("laterVersion", "")) && now < prefs.getLong("laterUntil", 0)) return;
        dialog = new AlertDialog.Builder(activity)
            .setTitle("发现新版本 MORAI " + latest.version())
            .setMessage("当前版本 " + current + "。将从官网下载安卓安装包，校验通过后由系统确认安装。")
            .setPositiveButton("立即更新", (d, which) -> start(latest))
            .setNegativeButton("稍后提醒", (d, which) -> later(latest))
            .setOnCancelListener(d -> later(latest))
            .show();
    }

    private void later(AndroidRelease release) {
        prefs.edit().putString("laterVersion", release.version())
            .putLong("laterUntil", System.currentTimeMillis() + TimeUnit.DAYS.toMillis(1)).apply();
    }

    private void start(AndroidRelease release) {
        if (activity.getPackageManager().canRequestPackageInstalls()) {
            download(release);
            return;
        }
        awaitingPermission = release;
        try {
            settings.launch(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + activity.getPackageName())));
        } catch (RuntimeException error) {
            awaitingPermission = null;
            toast("请在系统设置中允许 MORAI 安装应用，再检查更新。");
        }
    }

    private static HttpURLConnection connect(String origin, String path) throws IOException {
        HttpURLConnection connection = (HttpURLConnection) new URL(origin + path).openConnection();
        connection.setInstanceFollowRedirects(false);
        connection.setConnectTimeout(8000);
        connection.setReadTimeout(20000);
        connection.setUseCaches(false);
        connection.setRequestProperty("Accept-Encoding", "identity");
        return connection;
    }

    private static String text(String path) throws IOException {
        HttpURLConnection connection = connect(AndroidRelease.SITE, path);
        try {
            if (connection.getResponseCode() != 200) throw new IOException();
            try (InputStream input = connection.getInputStream(); ByteArrayOutputStream bytes = new ByteArrayOutputStream()) {
                byte[] block = new byte[8192];
                int n;
                while ((n = input.read(block)) != -1) {
                    if (bytes.size() + n > 512 * 1024) throw new IOException();
                    bytes.write(block, 0, n);
                }
                return bytes.toString("UTF-8");
            }
        } finally { connection.disconnect(); }
    }

    private void download(AndroidRelease release) {
        ProgressBar bar = new ProgressBar(activity, null, android.R.attr.progressBarStyleHorizontal);
        bar.setIndeterminate(true);
        int pad = Math.round(24 * activity.getResources().getDisplayMetrics().density);
        dialog = new AlertDialog.Builder(activity)
            .setTitle("正在下载 MORAI " + release.version())
            .setView(bar, pad, pad, pad, 0)
            .setNegativeButton("取消", (d, which) -> cancelDownload())
            .setOnCancelListener(d -> cancelDownload())
            .show();
        AlertDialog progress = dialog;
        download = worker.submit(() -> {
            File apk = new File(activity.getCacheDir(), "morai-update.apk");
            try {
                downloadOfficial(apk, release, percent -> bar.post(() -> {
                    bar.setIndeterminate(false);
                    bar.setProgress(percent);
                }));
                if (!matches(activity, apk, release.version(), 0)) throw new IOException();
                activity.runOnUiThread(() -> finishDownload(progress, apk));
            } catch (Exception error) {
                apk.delete();
                activity.runOnUiThread(() -> finishDownload(progress, null));
            }
        });
    }

    static AndroidRelease latestOfficial() throws IOException {
        return AndroidRelease.latest(text("/download.html"));
    }

    static String downloadOfficial(File apk, AndroidRelease release, IntConsumer progress) throws Exception {
        String hash = release.checksum(text(release.checksumPath()));
        if (apk.isFile()) {
            try (InputStream input = new FileInputStream(apk)) {
                AndroidRelease.copyVerified(input, null, apk.length(), hash, ignored -> {});
                return hash;
            } catch (IOException invalid) {
                if (!apk.delete() || Thread.currentThread().isInterrupted()) throw invalid;
            }
        }
        String[] origins = release.oss() ? new String[]{AndroidRelease.OSS, AndroidRelease.SITE} : new String[]{AndroidRelease.SITE};
        for (String origin : origins) {
            HttpURLConnection connection = connect(origin, release.path());
            try {
                if (connection.getResponseCode() != 200) throw new IOException();
                try (InputStream input = connection.getInputStream(); FileOutputStream out = new FileOutputStream(apk)) {
                    AndroidRelease.copyVerified(input, out, connection.getContentLengthLong(), hash, progress);
                }
                return hash;
            } catch (IOException error) {
                if (origin.equals(AndroidRelease.SITE) || Thread.currentThread().isInterrupted()) throw error;
            } finally { connection.disconnect(); }
        }
        throw new IOException("官网下载失败。");
    }

    @SuppressWarnings("deprecation")
    static long versionCode(PackageInfo info) {
        return Build.VERSION.SDK_INT >= 28 ? info.getLongVersionCode() : info.versionCode;
    }

    @SuppressWarnings("deprecation")
    static boolean matches(AppCompatActivity activity, File apk, String version, int code) throws PackageManager.NameNotFoundException {
        PackageManager pm = activity.getPackageManager();
        int flags = Build.VERSION.SDK_INT >= 28 ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES;
        PackageInfo installed = pm.getPackageInfo(activity.getPackageName(), flags);
        PackageInfo next = pm.getPackageArchiveInfo(apk.getAbsolutePath(), flags);
        if (next == null || !installed.packageName.equals(next.packageName) || !version.equals(next.versionName) ||
                (code > 0 && versionCode(next) != code)) return false;
        Signature[] before, after;
        if (Build.VERSION.SDK_INT >= 28) {
            if (next.getLongVersionCode() <= installed.getLongVersionCode() || next.signingInfo == null || installed.signingInfo == null) return false;
            before = installed.signingInfo.getApkContentsSigners();
            after = next.signingInfo.getApkContentsSigners();
        } else {
            if (next.versionCode <= installed.versionCode) return false;
            before = installed.signatures;
            after = next.signatures;
        }
        return before != null && before.length > 0 && Arrays.equals(before, after);
    }

    private void finishDownload(AlertDialog progress, File apk) {
        if (dialog != progress || download == null || activity.isDestroyed() || activity.isFinishing()) return;
        download = null;
        progress.dismiss();
        if (apk == null) {
            toast("下载或校验失败，请稍后重新检查更新。");
            return;
        }
        if (!activity.getLifecycle().getCurrentState().isAtLeast(Lifecycle.State.RESUMED)) return;
        try { install(activity, apk); }
        catch (RuntimeException error) { toast("无法启动系统安装程序，请到官网下载。"); }
    }

    static void install(AppCompatActivity activity, File apk) {
        Uri uri = FileProvider.getUriForFile(activity, activity.getPackageName() + ".fileprovider", apk);
        activity.startActivity(new Intent(Intent.ACTION_VIEW)
            .setDataAndType(uri, "application/vnd.android.package-archive")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION));
    }

    private void cancelDownload() {
        if (download != null) download.cancel(true);
        download = null;
    }

    void close() {
        cancelDownload();
        if (dialog != null) dialog.dismiss();
        worker.shutdownNow();
    }
}
