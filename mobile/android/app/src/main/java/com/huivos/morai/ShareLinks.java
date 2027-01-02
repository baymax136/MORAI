package com.huivos.morai;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.webkit.WebView;
import androidx.webkit.WebMessageCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import java.net.URI;
import java.util.Collections;

// The app shell can open the Android chooser. Project pages run in a separate
// WebView without this bridge. Never accept a target app or arbitrary Intent.
final class ShareLinks {
    private ShareLinks() {}

    static boolean isGuestLink(String value) {
        if (value == null || value.length() > 1024) return false;
        try {
            URI url = URI.create(value);
            String host = url.getHost();
            if (host == null || url.getRawUserInfo() != null || url.getRawQuery() != null ||
                url.getPort() == 0 || url.getPort() > 65535) return false;
            if ("https".equals(url.getScheme())) {
                return "/share.html".equals(url.getRawPath()) && url.getRawFragment() != null &&
                    url.getRawFragment().matches("[\\w-]{8,64}\\.[\\w-]{40,128}\\.[\\w-]{32}\\.[\\w-]{32}");
            }
            return "http".equals(url.getScheme()) && url.getPort() > 0 && url.getRawFragment() == null &&
                host.matches("(?:10\\.\\d+|172\\.(?:1[6-9]|2\\d|3[01])|192\\.168)\\.\\d+\\.\\d+") &&
                url.getRawPath().matches("/\\.morai-open/[\\w-]{32}");
        } catch (IllegalArgumentException invalid) {
            return false;
        }
    }

    static void attach(Activity activity, WebView shell, String origin) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return;
        WebViewCompat.addWebMessageListener(shell, "moraiShareLink", Collections.singleton(origin),
            (view, message, source, main, reply) -> {
                if (!main || activity.isFinishing() || activity.isDestroyed() ||
                    message.getType() != WebMessageCompat.TYPE_STRING) return;
                String link = message.getData();
                if (!isGuestLink(link)) {
                    reply.postMessage("failed");
                    return;
                }
                Intent send = new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, link);
                try {
                    activity.startActivity(Intent.createChooser(send, "分享链接"));
                } catch (ActivityNotFoundException | SecurityException error) {
                    reply.postMessage("failed");
                }
            });
    }
}
