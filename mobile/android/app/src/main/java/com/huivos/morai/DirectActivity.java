package com.huivos.morai;

import android.Manifest;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.LinearLayout;
import androidx.activity.OnBackPressedCallback;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.appcompat.app.AlertDialog;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import java.io.ByteArrayInputStream;
import java.io.IOException;

public class DirectActivity extends AppCompatActivity {
    private WebView page;
    private String origin;
    private WorkspaceFileSaver fileSaver;
    private GroupUpdates groupUpdates;
    private PetOverlaySource petSource;
    private NativeSpeechBridge speech;
    private PermissionRequest pendingMic;
    private AlertDialog micPrompt;
    private boolean micAllowedForPage;
    private boolean requestingMic;
    private final ActivityResultLauncher<String> microphone = registerForActivityResult(
        new ActivityResultContracts.RequestPermission(), granted -> {
            requestingMic = false;
            finishMicRequest(granted);
        });
    private ValueCallback<Uri[]> fileCallback;
    private final ActivityResultLauncher<Intent> picker = registerForActivityResult(
        new ActivityResultContracts.StartActivityForResult(), result -> {
            if (fileCallback == null) return;
            fileCallback.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result.getResultCode(), result.getData()));
            fileCallback = null;
        });

    @Override
    public void onCreate(Bundle saved) {
        super.onCreate(saved);
        Uri target = MoraiAndroid.directUri(getIntent().getDataString() == null ? "" : getIntent().getDataString());
        if (target == null) { finish(); return; }
        origin = MoraiAndroid.origin(target);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        ViewCompat.setOnApplyWindowInsetsListener(root, (view, insets) -> {
            int bars = WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout();
            var system = insets.getInsets(bars);
            view.setPadding(system.left, system.top, system.right, system.bottom);
            return new WindowInsetsCompat.Builder(insets).setInsets(bars, Insets.NONE).build();
        });
        LinearLayout bar = new LinearLayout(this);
        Button back = new Button(this);
        back.setText("返回电脑列表");
        back.setOnClickListener(view -> finish());
        Button pet = new Button(this);
        pet.setText("桌宠悬浮");
        pet.setOnClickListener(view -> petSource.openSettings());
        bar.addView(back, new LinearLayout.LayoutParams(0, -2, 1));
        bar.addView(pet, new LinearLayout.LayoutParams(0, -2, 1));
        root.addView(bar);
        page = new WebView(this);
        petSource = new PetOverlaySource(this, page, origin);
        page.getSettings().setJavaScriptEnabled(true);
        page.getSettings().setDomStorageEnabled(true);
        page.getSettings().setAllowFileAccess(false);
        page.getSettings().setMediaPlaybackRequiresUserGesture(false);
        fileSaver = new WorkspaceFileSaver(this);
        fileSaver.attach(page, origin);
        groupUpdates = new GroupUpdates(this, page, origin);
        speech = new NativeSpeechBridge(this);
        speech.attach(page, origin);
        new TaskNotificationBridge(this).attach(page, origin, false);
        page.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageStarted(WebView view, String url, Bitmap favicon) {
                speech.stop();
                micAllowedForPage = false;
                finishMicRequest(false);
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                if (sameOrigin(url)) return false;
                if (request.isForMainFrame() && request.hasGesture() && "https".equals(url.getScheme())) {
                    try { startActivity(new Intent(Intent.ACTION_VIEW, url)); } catch (ActivityNotFoundException ignored) { }
                }
                return true;
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                if ("http".equals(url.getScheme()) && !sameOrigin(url)) {
                    return new WebResourceResponse("text/plain", "UTF-8", new ByteArrayInputStream(new byte[0]));
                }
                if (!request.isForMainFrame() && "GET".equals(request.getMethod()) && sameOrigin(url)) {
                    return localAppAsset(url.getPath());
                }
                return null;
            }

            @Override
            public void onPageCommitVisible(WebView view, String url) {
                petSource.syncVisibility();
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                Uri loaded = Uri.parse(url);
                String path = loaded.getPath();
                if (sameOrigin(loaded) && ("/".equals(path) || "/index.html".equals(path) || "/settings".equals(path))) {
                    view.evaluateJavascript("void import('/android-direct-download.js')", null);
                }
            }
        });
        page.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(PermissionRequest request) {
                String[] resources = request.getResources();
                if (pendingMic != null || requestingMic || resources.length != 1 ||
                    !PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resources[0]) || !isMicPage(request)) {
                    request.deny();
                    return;
                }
                pendingMic = request;
                // The app's Android permission alone does not authorize a remote computer.
                if (micAllowedForPage) requestSystemMic();
                else micPrompt = new AlertDialog.Builder(DirectActivity.this)
                    .setTitle("允许使用麦克风？")
                    .setMessage("允许当前连接的电脑页面使用麦克风进行语音输入？\n" + origin)
                    .setPositiveButton("允许", (dialog, which) -> requestSystemMic())
                    .setNegativeButton("取消", (dialog, which) -> finishMicRequest(false))
                    .setOnCancelListener(dialog -> finishMicRequest(false))
                    .show();
            }

            @Override
            public void onPermissionRequestCanceled(PermissionRequest request) {
                if (request == pendingMic) {
                    pendingMic = null;
                    finishMicRequest(false);
                }
            }

            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams parameters) {
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = callback;
                try { picker.launch(parameters.createIntent()); }
                catch (ActivityNotFoundException error) { fileCallback.onReceiveValue(null); fileCallback = null; }
                return true;
            }
        });
        root.addView(page, new LinearLayout.LayoutParams(-1, 0, 1));
        setContentView(root);
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (page.canGoBack()) page.goBack();
                else finish();
            }
        });
        ConfigurationBack.install(this, page);
        if (saved == null || page.restoreState(saved) == null) page.loadUrl(target.toString());
    }

    private boolean sameOrigin(Uri url) {
        return MoraiAndroid.directUri(url.toString()) != null && origin.equals(MoraiAndroid.origin(url));
    }

    private boolean isMicPage(PermissionRequest request) {
        if (isFinishing() || isDestroyed() || page.getUrl() == null || request.getOrigin() == null ||
            !"https".equals(request.getOrigin().getScheme()) || !sameOrigin(request.getOrigin())) return false;
        Uri current = Uri.parse(page.getUrl());
        String path = current.getPath();
        return sameOrigin(current) && ("/".equals(path) || "/index.html".equals(path));
    }

    private void requestSystemMic() {
        if (pendingMic == null || !isMicPage(pendingMic)) {
            finishMicRequest(false);
        } else if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            finishMicRequest(true);
        } else {
            requestingMic = true;
            microphone.launch(Manifest.permission.RECORD_AUDIO);
        }
    }

    private void finishMicRequest(boolean granted) {
        if (micPrompt != null) micPrompt.dismiss();
        micPrompt = null;
        PermissionRequest request = pendingMic;
        pendingMic = null;
        if (request == null) return;
        if (granted && isMicPage(request)) {
            micAllowedForPage = true;
            request.grant(new String[] { PermissionRequest.RESOURCE_AUDIO_CAPTURE });
        } else request.deny();
    }

    private WebResourceResponse localAppAsset(String path) {
        if (path == null) return null;
        String type = switch (path) {
            case "/message.js", "/workspace-link.js", "/workspace-files.js", "/workspace-download.js", "/android-direct-download.js",
                "/workspace-preview.js", "/preview-zoom.js", "/workspace-html.js", "/sheet-worker.js", "/vendor/xlsx.js",
                "/android-tts.js", "/android-pull-refresh.js", "/quick-settings.js", "/setting-controls.js", "/tts-player.js", "/pet.js",
                "/speech-strategy.js", "/voice-settings.js", "/offline-dictation.js",
                "/voice.js", "/voice-focus.js", "/voice-stream.js", "/phone-speech.js", "/speech-format.js", "/speech-text.js", "/speech-numbers.js", "/speech-consensus.js",
                "/speech-arbitration.js", "/speech-intent.js", "/speech-lite.js", "/speech-lite-model.js",
                "/speech-tools.js", "/speech-recovery.js", "/voice-worklet.js", "/error-text.js" -> "text/javascript";
            case "/workspace-runner.html" -> "text/html";
            case "/android-pet-visibility.css", "/android-pull-refresh.css", "/quick-settings.css", "/voice-hold.css" -> "text/css";
            default -> null;
        };
        if (type == null) return null;
        try {
            return new WebResourceResponse(type, "UTF-8", getAssets().open("public" + path));
        } catch (IOException ignored) {
            return null;
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        TaskNotificationBridge.foreground(page);
        if (speech != null) speech.resume();
        if (petSource != null) petSource.resume();
    }

    @Override
    protected void onPause() {
        if (speech != null) speech.pause();
        if (petSource != null) petSource.pause();
        super.onPause();
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        Uri target = intent.getData();
        if (target == null || origin == null) return;
        if (sameOrigin(target)) PetOverlaySource.returnToConversation(page, target);
        else startActivity(new Intent(this, DirectActivity.class).setData(target));
    }

    @Override
    protected void onSaveInstanceState(Bundle state) { super.onSaveInstanceState(state); if (page != null) page.saveState(state); }

    @Override
    protected void onDestroy() {
        if (page != null) TaskMessageService.unwatch(page);
        if (groupUpdates != null) groupUpdates.close();
        finishMicRequest(false);
        if (speech != null) speech.pause();
        if (fileSaver != null) fileSaver.close();
        if (fileCallback != null) fileCallback.onReceiveValue(null);
        if (page != null) page.destroy();
        super.onDestroy();
    }
}
