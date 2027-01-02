package com.huivos.morai;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.provider.Settings;
import android.webkit.WebView;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import java.util.Collections;
import java.util.function.Consumer;
import org.json.JSONObject;

final class PetOverlaySource {
    static final String SESSION = "moraiPetSession";
    static final String MOTION_CATALOG = "moraiPetMotionCatalog";
    static final String READ_MOTIONS = """
        (() => {
            let catalog = { choices: [] };
            document.querySelector('.morai-pet')?.dispatchEvent(new CustomEvent('morai:read-overlay-motions', {
                detail: result => { catalog = result; }
            }));
            let length = 0;
            const choices = [];
            for (const choice of catalog.choices) {
                if (choice.value.length > 1024) continue;
                const label = String(choice.label).slice(0, 160);
                length += choice.value.length + label.length + 32;
                if (length > 60000) break;
                choices.push({ value: choice.value, label });
            }
            return { skin: catalog.skin, name: catalog.name?.slice(0, 160), choices };
        })()
        """;
    private static final String SNAPSHOT = """
        (() => {
            const url = location.pathname === '/settings'
                ? new URL(document.getElementById('config-back')?.href || '/', location.origin) : new URL(location.href);
            const preference = name => localStorage.getItem('morai:' + name);
            const agent = url.searchParams.get('agent') || 'codex';
            const pet = document.querySelector('.morai-pet');
            const state = window.moraiPetSettings?.();
            let behavior;
            try { behavior = JSON.parse(preference('pet-behavior')); } catch { behavior = null; }
            return {
                skin: state?.skin || preference('pet-skin') || 'slime',
                liveSettings: state?.liveSettings || null,
                size: state?.size ?? Number(preference('pet-size') || 1),
                opacity: state?.opacity ?? Number(preference('pet-opacity') || 1),
                behavior: state?.behavior ?? behavior,
                width: Number.parseFloat(pet?.style.width), height: Number.parseFloat(pet?.style.height),
                thread: url.searchParams.get('thread') || '', agent, mode: url.searchParams.get('mode') || '',
                chat: url.searchParams.get('chat') || '',
                profile: window.__moraiRelay?.getActiveProfile?.() || null
            };
        })()
        """;
    private static final String SET_VISIBILITY = """
        (showing => {
            const root = document.documentElement;
            if (!root) return;
            if (showing && !document.getElementById('morai-native-pet-styles')) {
                const style = document.createElement('link');
                style.id = 'morai-native-pet-styles';
                style.rel = 'stylesheet';
                style.href = '/android-pet-visibility.css';
                (document.head || root).append(style);
            }
            root.toggleAttribute('data-morai-native-pet', showing);
        })
        """;

    private final Activity activity;
    private final WebView web;
    private final String directOrigin;
    private final Runnable visibilityChanged = this::syncVisibility;
    private boolean active;
    private boolean restoreRequested;
    private final Runnable poll = new Runnable() {
        @Override
        public void run() {
            if (!active) return;
            if (PetOverlayService.isShowing() || !restoreRequested && PetOverlaySettings.overlayEnabled(activity)
                && Settings.canDrawOverlays(activity)) capture(PetOverlaySource.this::syncSession, false);
            web.postDelayed(this, 1200);
        }
    };

    PetOverlaySource(Activity activity, WebView web, String directOrigin) {
        this.activity = activity;
        this.web = web;
        this.directOrigin = directOrigin;
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            String origin = directOrigin == null ? TaskNotificationBridge.APP_ORIGIN : directOrigin;
            WebViewCompat.addWebMessageListener(web, "moraiPetControl", Collections.singleton(origin),
                (view, message, source, mainFrame, reply) -> {
                    if (!mainFrame || !active || !PetOverlayService.isShowing() || !isTrustedOrigin()) return;
                    String raw = message.getData();
                    if (raw == null || raw.length() > 8192) return;
                    if ("sync".equals(raw)) capture(this::syncSession, false);
                    else try {
                        JSONObject command = new JSONObject(raw);
                        capture(session -> {
                            if (session.optString("skin").equals(command.optString("skin"))) {
                                syncSession(session);
                                PetOverlayService.sendControl(command);
                            }
                        }, false);
                    } catch (org.json.JSONException ignored) { }
                });
        }
    }

    void resume() {
        active = true;
        restoreRequested = false;
        PetOverlayService.addVisibilityListener(visibilityChanged);
        syncVisibility();
        web.removeCallbacks(poll);
        web.post(poll);
    }

    void pause() {
        if (active && PetOverlayService.isShowing()) capture(this::syncSession, true);
        active = false;
        PetOverlayService.removeVisibilityListener(visibilityChanged);
        web.removeCallbacks(poll);
    }

    private void syncSession(JSONObject captured) {
        JSONObject session = captured;
        if (directOrigin == null && session.optJSONObject("profile") == null) {
            session = PetOverlaySettings.rememberedLocalSession(activity);
            if (session == null) return;
        }
        if (PetOverlayService.isShowing()) PetOverlayService.updateSession(session);
        else if (active && !restoreRequested && PetOverlaySettings.overlayEnabled(activity) && Settings.canDrawOverlays(activity)) {
            restoreRequested = true;
            try { PetOverlayService.show(activity, session.toString(), false); }
            catch (IllegalStateException | SecurityException ignored) { }
        }
    }

    void syncVisibility() {
        if (activity.isDestroyed() || !isTrustedOrigin()) return;
        web.evaluateJavascript(SET_VISIBILITY + "(" + PetOverlayService.isShowing() + ")", null);
    }

    void openSettings() {
        capture(session -> {
            PetOverlayService.updateSession(session);
            web.evaluateJavascript(READ_MOTIONS, catalog -> {
                if (!active || activity.isFinishing() || activity.isDestroyed() || !isTrustedOrigin()) return;
                activity.startActivity(new Intent(activity, PetOverlayActivity.class).putExtra(SESSION, session.toString())
                    .putExtra(MOTION_CATALOG, catalog));
            });
        }, false);
    }

    private boolean isTrustedOrigin() {
        String url = web.getUrl();
        if (url == null) return false;
        Uri uri = Uri.parse(url);
        return directOrigin == null ? "https".equals(uri.getScheme()) && "morai.localhost".equals(uri.getHost())
            && (uri.getPort() == -1 || uri.getPort() == 443)
            : MoraiAndroid.directUri(url) != null && directOrigin.equals(MoraiAndroid.origin(uri));
    }

    private void capture(Consumer<JSONObject> ready, boolean allowPaused) {
        if (!isTrustedOrigin()) return;
        web.evaluateJavascript(SNAPSHOT, result -> {
            if ((!active && !allowPaused) || activity.isFinishing() || activity.isDestroyed() || !isTrustedOrigin()) return;
            try {
                JSONObject session = new JSONObject(result);
                if (directOrigin != null) {
                    session.remove("profile");
                    session.put("directOrigin", directOrigin);
                }
                ready.accept(session);
            } catch (Exception ignored) { }
        });
    }

    static Uri conversationUri(JSONObject session, Uri base) {
        Uri.Builder target = base.buildUpon().path("/").clearQuery().fragment(null);
        JSONObject profile = session.optJSONObject("profile");
        String host = profile == null ? "" : profile.optString("hostId");
        if (host.matches("[a-zA-Z0-9_-]{8,128}")) target.appendQueryParameter("relayHost", host);
        String activity = session.optString("activity");
        if (activity.matches("[a-zA-Z0-9_-]{1,128}")) target.appendQueryParameter("activity", activity);
        if (session.optString("mode").equals("chatgpt")) {
            target.appendQueryParameter("mode", "chatgpt");
            String chat = session.optString("chat");
            if (chat.matches("[a-zA-Z0-9][a-zA-Z0-9_-]{7,127}")) target.appendQueryParameter("chat", chat);
        } else {
            String agent = session.optString("agent");
            if (!agent.equals("codex") && agent.matches("[a-z][a-z0-9_-]{1,31}")) target.appendQueryParameter("agent", agent);
            String thread = session.optString("thread");
            if (thread.matches("[a-zA-Z0-9][a-zA-Z0-9_-]{7,127}")) target.appendQueryParameter("thread", thread);
        }
        return target.build();
    }

    static void returnToConversation(WebView view, Uri target) {
        String current = view.getUrl();
        if (target.toString().equals(current)) return;
        if (target.getQueryParameter("relayHost") != null && "morai.localhost".equals(target.getHost())) {
            view.evaluateJavascript("window.__moraiAndroid?.openConversation?.(" + JSONObject.quote(target.toString()) + ")",
                handled -> { if (!"true".equals(handled)) view.loadUrl(target.toString()); });
            return;
        }
        if (current != null && "/settings".equals(Uri.parse(current).getPath())) {
            view.evaluateJavascript("(() => { const link = document.getElementById('config-back'); " +
                "if (link?.href !== " + JSONObject.quote(target.toString()) + ") return false; " +
                "link.click(); return true; })()", handled -> { if (!"true".equals(handled)) view.loadUrl(target.toString()); });
        } else view.loadUrl(target.toString());
    }
}
