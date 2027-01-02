package com.huivos.morai;

import android.webkit.WebView;
import androidx.activity.ComponentActivity;
import androidx.activity.OnBackPressedCallback;

final class ConfigurationBack {
    private static final String HANDLE_BACK = """
        (() => {
            if (typeof window.__moraiHandleBack === 'function') return window.__moraiHandleBack();
            // Direct connections may serve an older frontend.
            const dialogs = document.querySelectorAll('dialog[open]');
            const dialog = document.activeElement?.closest('dialog[open]') || dialogs[dialogs.length - 1];
            if (dialog) {
                if (dialog.dispatchEvent(new Event('cancel', { cancelable: true }))) dialog.close();
                return true;
            }
            const menu = document.getElementById('settings-menu');
            if (menu && !menu.hidden) {
                document.getElementById('settings-trigger')?.click();
                return true;
            }
            const configuration = document.getElementById('configuration');
            const back = document.getElementById('config-back');
            if (location.pathname === '/settings' && configuration && !configuration.hidden && back) {
                back.click();
                return true;
            }
            return location.pathname === '/' || location.pathname === '/index.html' ? false : 'page';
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
                webView.evaluateJavascript(HANDLE_BACK, result -> {
                    pending = false;
                    if (activity.isFinishing() || activity.isDestroyed()) return;
                    if ("\"page\"".equals(result) && webView.canGoBack()) {
                        webView.goBack();
                        return;
                    }
                    if (!"false".equals(result) && !"\"page\"".equals(result)) return;
                    if (activity instanceof MainActivity && activity.moveTaskToBack(true)) return;
                    setEnabled(false);
                    try { dispatcher.onBackPressed(); }
                    finally { setEnabled(true); }
                });
            }
        });
    }
}
