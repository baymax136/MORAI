package com.huivos.morai;

import android.net.Uri;
import android.webkit.*;
import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebMessageCompat;
import androidx.webkit.WebViewCompat;
import java.io.*;
import java.net.HttpURLConnection;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;

// A private origin with bundled scripts only. The UI WebViews can pause, switch
// hosts or be destroyed without owning any request or document stream.
final class WorkspaceDownloadView extends WebView {
    private static final String ORIGIN = "https://morai-download.localhost";
    private static final String ENTRY = ORIGIN + "/android-download.html";
    private static final byte[] PAGE = ("<!doctype html><meta charset=utf-8>" +
        "<script type=module src=/android-download.js></script>").getBytes(StandardCharsets.UTF_8);
    private final Set<HttpURLConnection> reads = ConcurrentHashMap.newKeySet();
    private final Set<String> directPaths = new HashSet<>();
    private final WorkspaceDownload job;
    private volatile boolean closed;

    interface Receiver {
        void message(String json, byte[] bytes, JavaScriptReplyProxy reply);
        void failed();
    }

    WorkspaceDownloadView(WorkspaceDownload job, Receiver receiver) {
        super(job.app);
        this.job = job;
        if (job.profile == null) {
            for (int i = 0; i < job.files.length(); i++) directPaths.add(job.files.optJSONObject(i).optString("url"));
        }
        getSettings().setAllowFileAccess(false);
        getSettings().setAllowContentAccess(false);
        getSettings().setJavaScriptEnabled(true);
        getSettings().setCacheMode(WebSettings.LOAD_NO_CACHE);
        setRendererPriorityPolicy(RENDERER_PRIORITY_IMPORTANT, false);
        WebViewCompat.addWebMessageListener(this, "moraiDownloadPipe", Collections.singleton(ORIGIN),
            (view, message, origin, main, reply) -> {
                if (closed || !main) return;
                if (message.getType() == WebMessageCompat.TYPE_ARRAY_BUFFER)
                    receiver.message(null, message.getArrayBuffer(), reply);
                else receiver.message(message.getData(), null, reply);
            });
        setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) { return true; }
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (closed || !"GET".equals(request.getMethod()) || !uri.toString().startsWith(ORIGIN + "/"))
                    return failure(403);
                if (request.isForMainFrame()) {
                    if (!ENTRY.equals(uri.toString())) return failure(403);
                    return new WebResourceResponse("text/html", "UTF-8", new ByteArrayInputStream(PAGE));
                }
                String path = uri.getEncodedPath();
                if (path == null) return failure(404);
                if (path.startsWith("/api/")) {
                    String route = path + "?" + uri.getEncodedQuery();
                    return directPaths.contains(route) ? direct(route, request) : failure(403);
                }
                return switch (path) {
                    case "/android-download.js", "/workspace-download.js", "/relay-client.mjs",
                        "/tunnel-crypto.mjs", "/tunnel-mux.mjs", "/relay-origins.mjs" -> script(path);
                    default -> failure(404);
                };
            }
            @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (!closed && request.isForMainFrame()) receiver.failed();
            }
            @Override public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse error) {
                if (!closed && request.isForMainFrame()) receiver.failed();
            }
            @Override public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                if (!closed) receiver.failed();
                return true;
            }
        });
    }

    void start() {
        // loadDataWithBaseURL can issue a data: main-frame request, which the
        // private-origin filter must reject. Serve the entry like its modules.
        loadUrl(ENTRY);
    }

    private WebResourceResponse script(String path) {
        try { return new WebResourceResponse("text/javascript", "UTF-8", job.app.getAssets().open("public" + path)); }
        catch (IOException e) { return failure(404); }
    }

    private WebResourceResponse failure(int code) {
        return new WebResourceResponse("text/plain", "UTF-8", code, "Download error", Collections.emptyMap(),
            new ByteArrayInputStream(new byte[0]));
    }

    private WebResourceResponse direct(String route, WebResourceRequest request) {
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URI(job.origin + route).toURL().openConnection();
            reads.add(connection);
            if (closed) throw new IOException();
            connection.setInstanceFollowRedirects(false);
            connection.setUseCaches(false);
            connection.setConnectTimeout(8000);
            connection.setReadTimeout(20_000);
            connection.setRequestProperty("Accept-Encoding", "identity");
            if (job.cookie != null) connection.setRequestProperty("Cookie", job.cookie);
            for (var header : request.getRequestHeaders().entrySet()) {
                String key = header.getKey();
                if (key.equalsIgnoreCase("X-Morai-File-Range"))
                    connection.setRequestProperty("Range", header.getValue());
                if (key.equalsIgnoreCase("If-Match"))
                    connection.setRequestProperty("If-Match", header.getValue());
            }
            int status = connection.getResponseCode();
            if (status != 200 && status != 206) {
                reads.remove(connection);
                connection.disconnect();
                return failure(status >= 400 && status < 600 ? status : 403);
            }
            var headers = new HashMap<String, String>();
            headers.put("Cache-Control", "no-store");
            headers.put("X-Content-Type-Options", "nosniff");
            // WebView can inject Content-Length: 0 for an intercepted stream.
            // Keep the desktop's length separate so it cannot become "0, 262144".
            long length = connection.getContentLengthLong();
            if (length >= 0) headers.put("X-Morai-File-Length", Long.toString(length));
            for (String key : new String[]{"Content-Range", "ETag", "Accept-Ranges"}) {
                String value = connection.getHeaderField(key);
                if (value != null) headers.put(key, value);
            }
            HttpURLConnection current = connection;
            var input = new FilterInputStream(connection.getInputStream()) {
                @Override public void close() throws IOException {
                    try { super.close(); }
                    finally { reads.remove(current); current.disconnect(); }
                }
            };
            return new WebResourceResponse("application/octet-stream", null, status,
                status == 206 ? "Partial Content" : "OK", headers, input);
        } catch (Exception error) {
            if (connection != null) { reads.remove(connection); connection.disconnect(); }
            return failure(503);
        }
    }

    @Override public void destroy() {
        closed = true;
        WorkspaceDownloadService.disk.execute(() -> {
            for (var connection : reads) connection.disconnect();
            reads.clear();
        });
        super.destroy();
    }
}
