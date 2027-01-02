package com.huivos.morai;

import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.WebView;
import androidx.core.splashscreen.SplashScreen;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.ServerPath;
import com.getcapacitor.WebViewListener;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {
    private WorkspaceFileSaver fileSaver;
    private WorkspaceWeb workspaceWeb;
    private PetOverlaySource petSource;
    private NativeSpeechBridge speech;
    private AppUpdates updates;
    private GroupUpdates groupUpdates;

    @Override
    public void onCreate(Bundle saved) {
        SplashScreen.installSplashScreen(this);
        registerPlugin(MoraiPlugin.class);
        super.onCreate(saved);
        if (getBridge() != null) {
            updates = new AppUpdates(this);
            ConfigurationBack.install(this, getBridge().getWebView());
            getBridge().addWebViewListener(new WebViewListener() {
                @Override
                public void onPageStarted(WebView view) { workspaceWeb.close(); speech.stop(); }

                @Override
                public void onPageCommitVisible(WebView view, String url) { petSource.syncVisibility(); }
            });
            openConversation(getIntent());
        }
    }

    @Override
    protected void load() {
        fileSaver = new WorkspaceFileSaver(this);
        var webView = (android.webkit.WebView) findViewById(com.getcapacitor.android.R.id.webview);
        PageUpdates pages=PageUpdates.get(this);
        String version=pages.openPage();
        if (pages.root(version)!=null) {
            bridgeBuilder.setServerPath(new ServerPath(ServerPath.PathType.BASE_PATH,pages.root(version).getAbsolutePath()));
        }
        pages.attach(this,webView,TaskNotificationBridge.APP_ORIGIN,version,true);
        webView.setBackgroundColor(0xff090f20);
        fileSaver.attach(webView, TaskNotificationBridge.APP_ORIGIN);
        ShareLinks.attach(this, webView, TaskNotificationBridge.APP_ORIGIN);
        workspaceWeb = new WorkspaceWeb(this, webView, TaskNotificationBridge.APP_ORIGIN);
        groupUpdates = new GroupUpdates(this, webView, TaskNotificationBridge.APP_ORIGIN);
        petSource = new PetOverlaySource(this, webView, null);
        speech = new NativeSpeechBridge(this);
        speech.attach(webView, TaskNotificationBridge.APP_ORIGIN);
        new TaskNotificationBridge(this).attach(webView, TaskNotificationBridge.APP_ORIGIN, true);
        super.load();
    }

    void openPetSettings() {
        runOnUiThread(() -> { if (petSource != null) petSource.openSettings(); });
    }

    void checkUpdate() {
        runOnUiThread(() -> { if (updates != null) updates.check(true); });
    }

    @Override
    public void onResume() {
        super.onResume();
        if (getBridge() != null) TaskNotificationBridge.foreground(getBridge().getWebView());
        if (speech != null) speech.resume();
        if (petSource != null) petSource.resume();
        if (updates != null) updates.check(false);
        PageUpdates.get(this).check(false);
    }

    @Override
    public void onPause() {
        if (speech != null) speech.pause();
        if (petSource != null) petSource.pause();
        super.onPause();
    }

    @Override
    public void onDestroy() {
        if (getBridge() != null) TaskMessageService.unwatch(getBridge().getWebView());
        if (updates != null) updates.close();
        if (groupUpdates != null) groupUpdates.close();
        if (speech != null) speech.pause();
        if (fileSaver != null) fileSaver.close();
        if (workspaceWeb != null) workspaceWeb.close();
        super.onDestroy();
    }

    @Override
    public void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        openConversation(intent);
    }

    private void openConversation(Intent intent) {
        String session = intent.getStringExtra(PetOverlaySource.SESSION);
        if (session != null && getBridge() != null) {
            intent.removeExtra(PetOverlaySource.SESSION);
            try {
                Uri target = PetOverlaySource.conversationUri(new JSONObject(session), Uri.parse(getBridge().getLocalUrl()));
                PetOverlaySource.returnToConversation(getBridge().getWebView(), target);
            } catch (Exception ignored) { }
        }
    }
}
