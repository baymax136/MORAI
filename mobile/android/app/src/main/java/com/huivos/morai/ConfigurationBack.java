package com.huivos.morai;

import android.webkit.WebView;
import androidx.activity.ComponentActivity;
import androidx.activity.OnBackPressedCallback;

final class ConfigurationBack {
    private static final String RETURN_TO_CHAT = """
        (() => {
            const configuration = document.getElementById('configuration');
            const back = document.getElementById('config-back');
            if (location.pathname !== '/settings' || !configuration || configuration.hidden || !back) return false;
            back.click();
            return true;
        })()
        """;

    private ConfigurationBack() {}

    static void install(ComponentActivity activity, WebView webView) {
        var dispatcher = activity.getOnBackPressedDispatcher();
        dispatcher.addCallback(activity, new OnBackPressedCallback(true) {
            private boolean pending;

            @Override
            public void handleOnBackPressed() {
                if (pending) return;
                pending = true;
                webView.evaluateJavascript(RETURN_TO_CHAT, result -> {
                    pending = false;
                    if ("true".equals(result) || activity.isFinishing() || activity.isDestroyed()) return;
                    if (activity instanceof MainActivity && activity.moveTaskToBack(true)) return;
                    setEnabled(false);
                    try { dispatcher.onBackPressed(); }
                    finally { setEnabled(true); }
                });
            }
        });
    }
}
