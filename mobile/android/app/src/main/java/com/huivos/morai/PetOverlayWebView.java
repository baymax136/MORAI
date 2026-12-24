package com.huivos.morai;

import android.content.Context;
import android.graphics.Color;
import android.net.Uri;
import android.webkit.CookieManager;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import androidx.webkit.WebViewAssetLoader;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import java.io.ByteArrayInputStream;
import java.io.FilterInputStream;
import java.io.IOException;
import java.net.HttpURLConnection;
import java.net.URI;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.Consumer;
import org.json.JSONObject;

final class PetOverlayWebView extends WebView {
    private static final String DOMAIN = "morai-pet.localhost";
    private static final String VIEWER = "https://" + DOMAIN + "/pet-overlay.html";
    private final Set<HttpURLConnection> reads = ConcurrentHashMap.newKeySet();
    private final ExecutorService closing = Executors.newSingleThreadExecutor();
    private final Consumer<String> onReminder;
    private volatile String directOrigin = "";
    private String sourceKey;
    private JSONObject settings;
    private final java.util.ArrayDeque<JSONObject> pendingControls = new java.util.ArrayDeque<>();
    private boolean ready;
    private int edgeX, edgeY;
    private volatile boolean destroyed;

    PetOverlayWebView(Context context, Consumer<String> onReminder) {
        super(context);
        this.onReminder = onReminder;
        setBackgroundColor(Color.TRANSPARENT);
        getSettings().setJavaScriptEnabled(true);
        getSettings().setDomStorageEnabled(true);
        getSettings().setAllowFileAccess(false);
        getSettings().setAllowContentAccess(false);
        getSettings().setUseWideViewPort(false);
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.addWebMessageListener(this, "moraiOverlayEvents", Collections.singleton("https://" + DOMAIN),
                (view, message, origin, isMainFrame, reply) -> {
                    String event = message.getData();
                    if (destroyed || !ready || !isMainFrame || event == null) return;
                    switch (event) {
                        case "approval", "complete", "error", "clear" -> onReminder.accept(event);
                        default -> {
                            if (event.length() > 4096) return;
                            try { PetReminderSound.notifyOnce(context, new JSONObject(event)); }
                            catch (org.json.JSONException ignored) { }
                        }
                    }
                });
        }
        WebViewAssetLoader.AssetsPathHandler assets = new WebViewAssetLoader.AssetsPathHandler(context);
        WebViewAssetLoader loader = new WebViewAssetLoader.Builder().setDomain(DOMAIN)
            .addPathHandler("/", path -> assets.handle("public/" + path)).build();
        setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) { return true; }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                if (destroyed || !"https".equals(url.getScheme()) || !DOMAIN.equals(url.getHost()) || !"GET".equals(request.getMethod())) {
                    return failure(403, "Forbidden");
                }
                String path = url.getPath();
                if (path == null) return failure(404, "Not Found");
                if (path.startsWith("/api/")) return readFromDesktop(url, path);
                WebResourceResponse local = loader.shouldInterceptRequest(url);
                return local == null ? failure(404, "Not Found") : local;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                if (!VIEWER.equals(url)) return;
                ready = true;
                applyEdges();
                applySettings();
                while (!pendingControls.isEmpty()) sendControl(pendingControls.removeFirst());
            }
        });
    }

    boolean atRight() { return edgeX > 0; }
    boolean atBottom() { return edgeY > 0; }

    void setEdges(int x, int y) {
        if (edgeX == x && edgeY == y) return;
        edgeX = x;
        edgeY = y;
        if (ready && !destroyed) applyEdges();
    }

    private void applyEdges() {
        evaluateJavascript("window.moraiSetOverlayEdges?.(" + edgeX + "," + edgeY + ")", null);
    }

    void setSession(JSONObject next, PetOverlaySettings preferences) {
        String origin = next.optString("directOrigin");
        Uri direct = MoraiAndroid.directUri(origin);
        directOrigin = direct == null ? "" : MoraiAndroid.origin(direct);
        try {
            settings = new JSONObject(next.toString());
            settings.put("animation", preferences.animationMode());
            settings.put("motions", PetOverlaySettings.motions(getContext(), next.optString("skin")));
            if (settings.optJSONObject("profile") != null) settings.put("identity", MoraiAndroid.readIdentity(getContext()));
        } catch (Exception error) { settings = next; }
        JSONObject profile = settings.optJSONObject("profile");
        String key = directOrigin + (profile == null ? "" : profile.toString());
        if (!key.equals(sourceKey)) {
            onReminder.accept("clear");
            boolean first = sourceKey == null;
            sourceKey = key;
            closeReads();
            if (first) loadUrl(VIEWER);
            else applySettings();
        } else applySettings();
    }

    void readMotionCatalog(Consumer<String> readyToUse) {
        if (ready && !destroyed) evaluateJavascript(PetOverlaySource.READ_MOTIONS, readyToUse::accept);
        else readyToUse.accept("{}");
    }

    private void applySettings() {
        if (ready && settings != null) evaluateJavascript("window.moraiSetOverlaySettings?.(JSON.parse(" + JSONObject.quote(settings.toString()) + "))", null);
    }

    void tapPet() {
        if (ready && !destroyed) evaluateJavascript("window.moraiTapPet?.()", null);
    }

    void sendControl(JSONObject command) {
        if (destroyed || settings == null || !settings.optString("skin").equals(command.optString("skin"))) return;
        if (!ready) {
            if (pendingControls.size() == 16) pendingControls.removeFirst();
            pendingControls.addLast(command);
            return;
        }
        evaluateJavascript("window.moraiPetCommand?.(JSON.parse(" + JSONObject.quote(command.toString()) + "))", null);
    }

    private WebResourceResponse readFromDesktop(Uri url, String path) {
        String origin = directOrigin;
        if (origin.isEmpty()) return failure(503, "Unavailable");
        boolean stream = path.matches("/api/(?:agents/[a-zA-Z0-9_-]+/)?threads/[a-zA-Z0-9_-]+/stream");
        boolean pet = path.equals("/api/pets") || path.startsWith("/api/pets/assets/") &&
            !path.contains("\\") && !path.matches(".*(?:^|/)\\.{1,2}(?:/|$).*");
        if (!stream && !pet) return failure(403, "Forbidden");
        HttpURLConnection connection = null;
        try {
            String address = origin + url.getEncodedPath() + (url.getEncodedQuery() == null ? "" : "?" + url.getEncodedQuery());
            connection = (HttpURLConnection) new URI(address).toURL().openConnection();
            reads.add(connection);
            if (destroyed) throw new IOException();
            connection.setInstanceFollowRedirects(false);
            connection.setConnectTimeout(5000);
            connection.setReadTimeout(stream ? 25_000 : 15_000);
            if (stream) connection.setRequestProperty("Accept", "text/event-stream");
            String cookie = CookieManager.getInstance().getCookie(address);
            if (cookie != null) connection.setRequestProperty("Cookie", cookie);
            int response = connection.getResponseCode();
            if (response != 200) {
                reads.remove(connection);
                connection.disconnect();
                return failure(response == 401 || response == 404 ? response : 503, "Unavailable");
            }
            String type = connection.getContentType();
            String mime = type == null ? "application/octet-stream" : type.split(";", 2)[0];
            var headers = new HashMap<String, String>();
            headers.put("Cache-Control", "no-store");
            headers.put("X-Content-Type-Options", "nosniff");
            if (mime.equals("image/svg+xml")) headers.put("Content-Security-Policy", "sandbox");
            HttpURLConnection current = connection;
            var input = new FilterInputStream(current.getInputStream()) {
                @Override
                public void close() throws IOException {
                    try { super.close(); }
                    finally { reads.remove(current); current.disconnect(); }
                }
            };
            return new WebResourceResponse(mime, stream || mime.contains("json") ? "UTF-8" : null, 200, "OK",
                headers, input);
        } catch (Exception error) {
            if (connection != null) { reads.remove(connection); connection.disconnect(); }
            return failure(503, "Unavailable");
        }
    }

    private WebResourceResponse failure(int status, String message) {
        return new WebResourceResponse("text/plain", "UTF-8", status, message, Collections.emptyMap(), new ByteArrayInputStream(new byte[0]));
    }

    private void closeReads() {
        var active = new ArrayList<>(reads);
        reads.removeAll(active);
        if (!active.isEmpty()) closing.execute(() -> active.forEach(HttpURLConnection::disconnect));
    }

    @Override
    public void destroy() {
        destroyed = true;
        closeReads();
        closing.shutdown();
        super.destroy();
    }
}
