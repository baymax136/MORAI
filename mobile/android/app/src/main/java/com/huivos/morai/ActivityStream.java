package com.huivos.morai;

import android.webkit.CookieManager;
import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.util.function.Consumer;

/** The bundled home page cannot use another origin's Strict pairing cookie directly. */
final class ActivityStream {
    final String id;
    private volatile HttpURLConnection connection;
    private volatile boolean closed;

    ActivityStream(String id) { this.id = id; }

    void read(String origin, Consumer<String> receive) throws Exception {
        String url = origin + "/api/activity/events";
        HttpURLConnection http = (HttpURLConnection) new URI(url).toURL().openConnection();
        connection = http;
        if (closed) return;
        http.setInstanceFollowRedirects(false);
        http.setUseCaches(false);
        http.setConnectTimeout(4000);
        http.setReadTimeout(30000);
        http.setRequestProperty("Accept", "text/event-stream");
        String cookie = CookieManager.getInstance().getCookie(url);
        if (cookie != null) http.setRequestProperty("Cookie", cookie);
        if (http.getResponseCode() != 200 || http.getContentType() == null ||
            !http.getContentType().startsWith("text/event-stream")) return;
        // MORAI sends one JSON line per event, including a null heartbeat.
        try (BufferedInputStream input = new BufferedInputStream(http.getInputStream())) {
            ByteArrayOutputStream line = new ByteArrayOutputStream();
            int ch;
            while (!closed && (ch = input.read()) != -1) {
                if (ch == '\n') {
                    String text = line.toString("UTF-8");
                    line.reset();
                    if (text.startsWith("data: ")) receive.accept(text.substring(6));
                } else if (line.size() >= 1024 * 1024) return;
                else line.write(ch);
            }
        }
    }

    void close() {
        closed = true;
        HttpURLConnection http = connection;
        if (http != null) http.disconnect();
    }
}
