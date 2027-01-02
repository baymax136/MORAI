package com.huivos.morai;

import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.provider.DocumentsContract;
import android.util.Base64;
import android.webkit.MimeTypeMap;
import android.webkit.WebView;
import androidx.activity.ComponentActivity;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import java.io.IOException;
import java.io.OutputStream;
import java.util.Collections;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;
import org.json.JSONObject;

final class WorkspaceFileSaver {
    private final ComponentActivity activity;
    private final ActivityResultLauncher<Intent> picker;
    private final ExecutorService writer = Executors.newSingleThreadExecutor();
    private JavaScriptReplyProxy choosing;
    private WorkspaceDownload choosingJob;
    private boolean saving;
    // Access the document and its stream on the writer thread.
    private Uri document;
    private OutputStream output;

    WorkspaceFileSaver(ComponentActivity activity) {
        this.activity = activity;
        picker = activity.registerForActivityResult(new ActivityResultContracts.StartActivityForResult(), result -> {
            Uri uri = result.getResultCode() == Activity.RESULT_OK && result.getData() != null
                ? result.getData().getData() : null;
            if (choosingJob != null) {
                WorkspaceDownload job = choosingJob;
                choosingJob = null;
                job.enqueue(uri);
                return;
            }
            JavaScriptReplyProxy reply = choosing;
            choosing = null;
            if (uri == null) {
                if (reply != null) reply.postMessage("{\"cancelled\":true}");
                return;
            }
            if (reply == null) {
                writer.execute(() -> deleteDocument(uri));
                return;
            }
            saving = true;
            writer.execute(() -> {
                document = uri;
                try {
                    output = activity.getContentResolver().openOutputStream(document, "w");
                    if (output == null) throw new IOException();
                    complete(reply, "{}", false);
                } catch (Exception error) {
                    fail(reply);
                }
            });
        });
    }

    void attach(WebView view, String origin) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return;
        WebViewCompat.addWebMessageListener(view, "moraiBackgroundDownloads", Collections.singleton(origin),
            (webView, message, sourceOrigin, isMainFrame, reply) -> {
                if (!isMainFrame || !isDownloadPage(webView)) return;
                String token = "";
                try {
                    var request = new JSONObject(message.getData());
                    token = request.getString("token");
                    String action = request.getString("action");
                    JSONObject result;
                    if ("start".equals(action) || "retry".equals(action)) {
                        if (choosing != null || choosingJob != null) throw new IOException("请先选择当前文件的保存位置。");
                        var job = WorkspaceDownload.prepare(activity, origin, request);
                        try {
                            if (job.canReuseDestination()) job.enqueue(job.destination);
                            else {
                                choosingJob = job;
                                choose(job.name);
                            }
                        } catch (RuntimeException error) {
                            choosingJob = null;
                            job.finish("failed", "无法选择保存位置。", job.restart(), null);
                        }
                        result = WorkspaceDownload.command(activity, origin, request);
                    } else result = WorkspaceDownload.command(activity, origin, request);
                    reply.postMessage(result.put("token", token).toString());
                } catch (Exception error) {
                    String reason = error instanceof IOException ? error.getMessage() : "无法启动下载，请确认原电脑连接。";
                    reply.postMessage("{\"token\":" + JSONObject.quote(token) + ",\"error\":" + JSONObject.quote(reason) + "}");
                }
            });
        WebViewCompat.addWebMessageListener(view, "moraiFileSaver", Collections.singleton(origin),
            (webView, message, sourceOrigin, isMainFrame, reply) -> {
                if (!isMainFrame || !isDownloadPage(webView)) return;
                try {
                    JSONObject data = new JSONObject(message.getData());
                    String action = data.optString("action");
                    if ("view".equals(action)) viewSaved(reply, data.getString("savedId"));
                    else if ("open".equals(action)) open(reply, data.getString("name"));
                    else if (saving) writer.execute(() -> write(reply, action, data));
                    else reply.postMessage("{\"error\":\"请重新选择文件的保存位置。\"}");
                } catch (Exception error) {
                    reply.postMessage("{\"error\":\"无法启动文件保存。\"}");
                }
            });
        // Do not use the file writer's reply channel while a transfer is active.
        WebViewCompat.addWebMessageListener(view, "moraiDownloadHistory", Collections.singleton(origin),
            (webView, message, sourceOrigin, isMainFrame, reply) -> {
                if (!isMainFrame || !isDownloadPage(webView)) return;
                try {
                    JSONArray keys = new JSONArray(message.getData());
                    if (keys.length() > 80) return;
                    Set<String> ids = new HashSet<>();
                    for (int i = 0; i < keys.length(); i++) {
                        String id = keys.optString(i);
                        if (id.equals(java.util.UUID.fromString(id).toString())) ids.add(id);
                    }
                    writer.execute(() -> forgetSaved(ids));
                } catch (Exception ignored) { }
            });
    }

    private static boolean isDownloadPage(WebView view) {
        String url = view.getUrl();
        if (url == null) return false;
        String path = Uri.parse(url).getPath();
        return "/".equals(path) || "/index.html".equals(path) || "/settings".equals(path);
    }

    private void forgetSaved(Set<String> ids) {
        SharedPreferences saved = activity.getSharedPreferences("morai-downloads", 0);
        SharedPreferences.Editor changes = saved.edit();
        Set<String> removed = new HashSet<>();
        for (String id : ids) {
            String value = saved.getString(id, null);
            if (value == null) continue;
            removed.add(value);
            changes.remove(id);
        }
        changes.apply();
        removed.removeAll(saved.getAll().values());
        if (document != null) removed.remove(document.toString());
        for (String uri : removed) {
            try {
                activity.getContentResolver().releasePersistableUriPermission(
                    Uri.parse(uri), Intent.FLAG_GRANT_READ_URI_PERMISSION);
            } catch (RuntimeException ignored) { }
        }
    }

    private void viewSaved(JavaScriptReplyProxy reply, String id) {
        try {
            String saved = activity.getSharedPreferences("morai-downloads", 0).getString(id, null);
            if (saved == null) throw new IOException();
            Uri uri = Uri.parse(saved);
            String mime = activity.getContentResolver().getType(uri);
            Intent intent = new Intent(Intent.ACTION_VIEW).setDataAndType(uri, mime == null ? "*/*" : mime)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            activity.startActivity(Intent.createChooser(intent, "打开已下载文件"));
            reply.postMessage("{}");
        } catch (Exception error) {
            reply.postMessage("{\"error\":\"无法打开此文件，请在系统文件管理器中查看。\"}");
        }
    }

    private void open(JavaScriptReplyProxy reply, String name) {
        if (choosing != null || choosingJob != null || saving) {
            reply.postMessage("{\"error\":\"请先完成当前文件的保存。\"}");
            return;
        }
        choosing = reply;
        try {
            choose(name);
        } catch (Exception error) {
            choosing = null;
            throw error;
        }
    }

    private void choose(String name) {
        int dot = name.lastIndexOf('.');
        String mime = dot < 0 ? null : MimeTypeMap.getSingleton()
            .getMimeTypeFromExtension(name.substring(dot + 1).toLowerCase(Locale.ROOT));
        picker.launch(new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
            .setType(mime == null ? "application/octet-stream" : mime).putExtra(Intent.EXTRA_TITLE, name));
    }

    private void write(JavaScriptReplyProxy reply, String action, JSONObject data) {
        try {
            if (output == null) throw new IOException();
            switch (action) {
                case "write":
                    output.write(Base64.decode(data.getString("bytes"), Base64.DEFAULT));
                    complete(reply, "{}", false);
                    break;
                case "finish":
                    output.close();
                    output = null;
                    String savedId = java.util.UUID.randomUUID().toString();
                    try {
                        activity.getContentResolver().takePersistableUriPermission(document, Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    } catch (SecurityException ignored) { }
                    activity.getSharedPreferences("morai-downloads", 0).edit().putString(savedId, document.toString()).apply();
                    document = null;
                    complete(reply, new JSONObject().put("savedId", savedId).toString(), true);
                    break;
                case "cancel":
                    discard();
                    complete(reply, "{}", true);
                    break;
                default:
                    throw new IOException();
            }
        } catch (Exception error) {
            fail(reply);
        }
    }

    private void fail(JavaScriptReplyProxy reply) {
        discard();
        complete(reply, "{\"error\":\"保存文件失败。\"}", true);
    }

    private void complete(JavaScriptReplyProxy reply, String message, boolean finished) {
        activity.runOnUiThread(() -> {
            if (finished) saving = false;
            if (!activity.isDestroyed()) reply.postMessage(message);
        });
    }

    private void discard() {
        if (output != null) {
            try { output.close(); } catch (IOException ignored) { }
            output = null;
        }
        if (document != null) {
            deleteDocument(document);
            document = null;
        }
    }

    private void deleteDocument(Uri uri) {
        try { DocumentsContract.deleteDocument(activity.getContentResolver(), uri); }
        catch (Exception ignored) { }
    }

    void close() {
        if (choosingJob != null) choosingJob.enqueue(null);
        writer.execute(this::discard);
        writer.shutdown();
    }
}
