package com.huivos.morai;

import android.app.Activity;
import android.app.Dialog;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.InsetDrawable;
import android.net.ConnectivityManager;
import android.net.LinkAddress;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewConfiguration;
import android.view.ViewGroup;
import android.webkit.*;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.ImageButton;
import android.widget.LinearLayout;
import android.widget.TextView;
import androidx.core.view.WindowCompat;
import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebMessageCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import org.json.JSONObject;

import java.io.*;
import java.net.*;
import java.nio.ByteBuffer;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicInteger;

// Only the trusted shell and native proxy hold transport credentials. The project runs in a
// different WebView with no Capacitor, file, speech or pairing interfaces.
final class WorkspaceWeb {
    private static final int WEB_WINDOW = 48;
    private final Activity activity;
    private final AtomicInteger sequence = new AtomicInteger();
    private Session current;

    WorkspaceWeb(Activity activity, WebView shell, String origin) {
        this.activity = activity;
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) ||
            !WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_ARRAY_BUFFER)) return;
        WebViewCompat.addWebMessageListener(shell, "moraiWorkspaceWeb", Collections.singleton(origin),
            (view, message, source, main, reply) -> {
                if (!main || activity.isFinishing() || activity.isDestroyed()) return;
                try {
                    if (message.getType() == WebMessageCompat.TYPE_ARRAY_BUFFER) {
                        byte[] packet = message.getArrayBuffer();
                        if (current == null || packet == null || packet.length <= 4 || packet.length > 49156) return;
                        var link = current.links.get(ByteBuffer.wrap(packet).getInt());
                        if (link != null && !link.queue.offer(packet)) link.close();
                        return;
                    }
                    var command = new JSONObject(message.getData());
                    String action = command.getString("action");
                    if ("listen".equals(action)) {
                        close();
                        current = new Session(reply);
                        current.listen();
                    } else if (current != null) {
                        var link = current.links.get(command.optInt("id"));
                        switch (action) {
                            case "show" -> current.show(command.getString("url"), command.optJSONObject("lan"),
                                command.optBoolean("canShare"));
                            case "resume" -> { if (current.dialog != null) current.dialog.show(); }
                            case "route" -> {
                                if (link != null) current.route(switch (command.optString("route")) {
                                    case "p2p" -> "WebRTC 直连";
                                    case "turn" -> "TURN 中继";
                                    case "relay" -> "加密中继";
                                    default -> "已配对连接";
                                });
                            }
                            case "close" -> close();
                            case "end" -> { if (link != null) link.close(); }
                            case "read" -> { if (link != null) link.window.release(); }
                        }
                    }
                } catch (Exception error) {
                    reply.postMessage("{\"action\":\"failed\"}");
                    close();
                }
            });
    }

    void close() {
        Session session = current;
        current = null;
        if (session != null) session.close();
    }

    // Normalized coordinates keep the tab reachable after rotation or resizing.
    static final class TabPosition {
        float x, y;
        private float downX, downY, startX, startY;
        boolean dragging;

        TabPosition(float x, float y) {
            this.x = clamp(x);
            this.y = clamp(y);
        }

        private static float clamp(float n) { return Math.max(0f, Math.min(1f, n)); }

        void down(float rawX, float rawY) {
            downX = rawX;
            downY = rawY;
            startX = x;
            startY = y;
            dragging = false;
        }

        void move(float rawX, float rawY, int slop, int width, int height) {
            float dx = rawX - downX, dy = rawY - downY;
            if (!dragging && Math.hypot(dx, dy) <= slop) return;
            dragging = true;
            if (width > 0) x = clamp(startX + dx / width);
            if (height > 0) y = clamp(startY + dy / height);
        }
    }

    private final class Session {
        final JavaScriptReplyProxy reply;
        final Map<Integer, Link> links = new ConcurrentHashMap<>();
        final ExecutorService io = Executors.newCachedThreadPool();
        volatile boolean closed;
        volatile ServerSocket listener;
        LinkAddress network;
        Network local;
        volatile Future<WorkspaceLan> lan;
        Dialog dialog;
        WebView page;
        TextView log;
        final StringBuilder history = new StringBuilder();
        String route = "正在连接";
        View fullscreen;
        WebChromeClient.CustomViewCallback fullscreenDone;

        Session(JavaScriptReplyProxy reply) { this.reply = reply; }

        void send(String action, int id) {
            activity.runOnUiThread(() -> {
                if (closed) return;
                String capacity = "listening".equals(action) ? ",\"webWindow\":" + WEB_WINDOW +
                    (network == null ? "" : ",\"webLan\":\"" + network.getAddress().getHostAddress() +
                        "/" + network.getPrefixLength() + "\"") : "";
                reply.postMessage("{\"action\":\"" + action + "\",\"id\":" + id + capacity + "}");
            });
        }

        LinkAddress localNetwork() {
            try {
                var manager = activity.getSystemService(ConnectivityManager.class);
                var active = manager.getActiveNetwork();
                var caps = manager.getNetworkCapabilities(active);
                if (caps == null || !(caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ||
                        caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET))) return null;
                var properties = manager.getLinkProperties(active);
                if (properties != null) for (var link : properties.getLinkAddresses()) {
                    if (link.getAddress() instanceof Inet4Address && link.getAddress().isSiteLocalAddress() &&
                            link.getPrefixLength() >= 8 && link.getPrefixLength() <= 30) {
                        local = active;
                        return link;
                    }
                }
            } catch (RuntimeException ignored) {}
            return null;
        }

        void listen() {
            io.execute(() -> {
                try (ServerSocket server = new ServerSocket(0, 12, InetAddress.getByName("127.0.0.1"))) {
                    listener = server;
                    if (closed) return;
                    network = localNetwork();
                    send("listening", server.getLocalPort());
                    while (!closed) {
                        Socket socket = server.accept();
                        if (closed || links.size() >= 16) { socket.close(); continue; }
                        socket.setTcpNoDelay(true);
                        int id = sequence.incrementAndGet();
                        Link link = new Link(socket, id);
                        links.put(id, link);
                        if (closed) { link.close(); return; }
                        io.execute(link::start);
                    }
                } catch (IOException | RejectedExecutionException error) {
                    if (!closed) send("failed", 0);
                }
            });
        }

        int dp(int value) {
            return Math.round(value * activity.getResources().getDisplayMetrics().density);
        }

        Button tool(LinearLayout bar, String label, float weight, View.OnClickListener click) {
            var button = new Button(activity, null, android.R.attr.borderlessButtonStyle);
            button.setText(label);
            button.setTextColor(0xff253149);
            button.setTextSize(15);
            button.setSingleLine();
            button.setPadding(dp(2), 0, dp(2), 0);
            button.setOnClickListener(click);
            bar.addView(button, new LinearLayout.LayoutParams(0, dp(48), weight));
            return button;
        }

        ImageButton toggle(boolean expand) {
            var button = new ImageButton(activity);
            String label = expand ? "展开工具栏" : "收起工具栏";
            button.setContentDescription(label);
            button.setTooltipText(label);
            button.setImageResource(expand ? R.drawable.ic_web_expand : R.drawable.ic_web_collapse);
            button.setScaleType(android.widget.ImageView.ScaleType.CENTER);
            button.setPadding(0, 0, 0, 0);
            if (expand) {
                var tab = new GradientDrawable();
                tab.setColor(0x85273142);
                tab.setCornerRadius(dp(12));
                button.setBackground(new InsetDrawable(tab, dp(6), dp(8), dp(6), dp(8)));
                button.setScaleType(android.widget.ImageView.ScaleType.FIT_CENTER);
                button.setPadding(dp(12), dp(11), dp(12), dp(11));
                button.setTooltipText("轻点展开工具栏，拖动调整位置");
            } else button.setBackgroundColor(Color.TRANSPARENT);
            return button;
        }

        void addFloatingTab(FrameLayout frame, ImageButton tab) {
            var prefs = activity.getSharedPreferences("morai-web-toolbar", Activity.MODE_PRIVATE);
            var position = new TabPosition(prefs.getFloat("x", 1f), prefs.getFloat("y", 0f));
            int slop = ViewConfiguration.get(activity).getScaledTouchSlop();
            // The visible pill is 32 × 24 dp. Keep a larger touch area around it.
            frame.addView(tab, new FrameLayout.LayoutParams(dp(44), dp(40), Gravity.TOP | Gravity.START));
            final float idleAlpha = .72f;
            tab.setAlpha(idleAlpha);
            class Drag implements View.OnTouchListener, View.OnLayoutChangeListener {
                boolean touching;
                int width() { return Math.max(0, frame.getWidth() - frame.getPaddingLeft() - frame.getPaddingRight() - tab.getWidth()); }
                int height() { return Math.max(0, frame.getHeight() - frame.getPaddingTop() - frame.getPaddingBottom() - tab.getHeight()); }
                void place() {
                    tab.setX(frame.getPaddingLeft() + width() * position.x);
                    tab.setY(frame.getPaddingTop() + height() * position.y);
                }
                @Override public void onLayoutChange(View v, int l, int t, int r, int b, int ol, int ot, int or, int ob) {
                    place();
                }
                @Override public boolean onTouch(View v, MotionEvent event) {
                    int action = event.getActionMasked();
                    if (action == MotionEvent.ACTION_DOWN) {
                        touching = true;
                        position.down(event.getRawX(), event.getRawY());
                        tab.setAlpha(1f);
                    } else if (action == MotionEvent.ACTION_CANCEL || action == MotionEvent.ACTION_POINTER_DOWN) {
                        touching = false;
                        tab.setAlpha(idleAlpha);
                    } else if (touching && (action == MotionEvent.ACTION_MOVE || action == MotionEvent.ACTION_UP)) {
                        position.move(event.getRawX(), event.getRawY(), slop, width(), height());
                        if (position.dragging) place();
                        if (action == MotionEvent.ACTION_UP) {
                            touching = false;
                            tab.setAlpha(idleAlpha);
                            if (position.dragging) prefs.edit().putFloat("x", position.x).putFloat("y", position.y).apply();
                            else tab.performClick();
                        }
                    }
                    return true;
                }
            }
            var drag = new Drag();
            tab.setOnTouchListener(drag);
            tab.addOnLayoutChangeListener(drag);
            frame.addOnLayoutChangeListener(drag);
        }

        void leaveFullscreen() {
            if (fullscreen == null) return;
            if (fullscreen.getParent() instanceof ViewGroup parent) parent.removeView(fullscreen);
            fullscreen = null;
            var callback = fullscreenDone;
            fullscreenDone = null;
            callback.onCustomViewHidden();
        }

        void route(String name) {
            if (closed || route.equals(name)) return;
            route = name;
            updateLog();
        }

        void updateLog() {
            if (log != null && log.getVisibility() == View.VISIBLE) log.setText("网页通道 · " + route + history);
        }

        void show(String url, JSONObject candidate, boolean canShare) throws IOException {
            if (listener == null || dialog != null) throw new IOException();
            String origin = "http://127.0.0.1:" + listener.getLocalPort() + "/";
            if (!url.startsWith(origin + ".morai-open/")) throw new IOException();
            if (network != null && candidate != null) {
                lan = io.submit(() -> new WorkspaceLan(network.getAddress(), network.getPrefixLength(),
                    candidate.getString("address"), candidate.getInt("port"),
                    candidate.getString("pin"), candidate.getString("token")));
            }
            dialog = new Dialog(activity, android.R.style.Theme_DeviceDefault_Light_NoActionBar) {
                @Override public void onBackPressed() {
                    if (fullscreen != null) leaveFullscreen();
                    else super.onBackPressed();
                }
            };
            var frame = new FrameLayout(activity);
            frame.setFitsSystemWindows(true);
            var root = new LinearLayout(activity);
            root.setOrientation(LinearLayout.VERTICAL);
            frame.addView(root);
            var bar = new LinearLayout(activity);
            bar.setBackgroundColor(0xfff6f8fc);
            root.addView(bar);
            tool(bar, "关闭网页", 1.5f, v -> dialog.dismiss());
            tool(bar, "后退", 1, v -> { if (page.canGoBack()) page.goBack(); });
            tool(bar, "刷新", 1, v -> page.reload());
            if (canShare) tool(bar, "分享", 1, v -> {
                // Keep this page and its sockets alive while the shell reviews the share.
                dialog.hide();
                send("share", 0);
            });
            log = new TextView(activity);
            log.setMaxLines(6);
            log.setTextIsSelectable(true);
            log.setVisibility(TextView.GONE);
            var logs = tool(bar, "日志", 1, v -> {
                v.setSelected(!v.isSelected());
                log.setVisibility(v.isSelected() ? View.VISIBLE : View.GONE);
                updateLog();
            });
            root.addView(log);
            var collapse = toggle(false);
            bar.addView(collapse, new LinearLayout.LayoutParams(dp(48), dp(48)));
            var expand = toggle(true);
            addFloatingTab(frame, expand);
            expand.setVisibility(View.GONE);
            collapse.setOnClickListener(v -> {
                bar.setVisibility(View.GONE);
                log.setVisibility(View.GONE);
                expand.setVisibility(View.VISIBLE);
            });
            expand.setOnClickListener(v -> {
                expand.setVisibility(View.GONE);
                bar.setVisibility(View.VISIBLE);
                if (logs.isSelected()) {
                    log.setVisibility(View.VISIBLE);
                    updateLog();
                }
            });
            page = new WebView(activity);
            page.getSettings().setJavaScriptEnabled(true);
            page.getSettings().setDomStorageEnabled(true);
            page.getSettings().setAllowFileAccess(false);
            page.getSettings().setAllowContentAccess(false);
            page.setWebChromeClient(new WebChromeClient() {
                @Override public boolean onConsoleMessage(ConsoleMessage message) {
                    history.append('\n').append(message.messageLevel()).append(' ').append(message.lineNumber())
                        .append(' ').append(message.message());
                    if (history.length() > 2000) history.delete(0, history.length() - 2000);
                    updateLog();
                    return true;
                }
                @Override public void onShowCustomView(View view, CustomViewCallback callback) {
                    if (closed || fullscreen != null) { callback.onCustomViewHidden(); return; }
                    fullscreen = view;
                    fullscreenDone = callback;
                    view.setBackgroundColor(Color.BLACK);
                    frame.addView(view, new FrameLayout.LayoutParams(-1, -1));
                }
                @Override public void onHideCustomView() { leaveFullscreen(); }
            });
            page.setWebViewClient(new WebViewClient() {
                @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                    return !req.getUrl().toString().startsWith(origin);
                }
                @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
                    String target = req.getUrl().toString();
                    if (target.startsWith(origin) || !req.isForMainFrame() && target.startsWith("https://")) return null;
                    return new WebResourceResponse("text/plain", "UTF-8", new ByteArrayInputStream(new byte[0]));
                }
            });
            root.addView(page, new LinearLayout.LayoutParams(-1, 0, 1));
            dialog.setContentView(frame);
            dialog.setOnDismissListener(unused -> {
                if (current == this) {
                    send("closed", 0);
                    WorkspaceWeb.this.close();
                }
            });
            dialog.show();
            WindowCompat.getInsetsController(dialog.getWindow(), frame).setAppearanceLightStatusBars(true);
            dialog.getWindow().setLayout(-1, -1);
            page.loadUrl(url);
        }

        void close() {
            closed = true;
            leaveFullscreen();
            if (dialog != null) dialog.dismiss();
            if (page != null) {
                if (page.getParent() instanceof ViewGroup parent) parent.removeView(page);
                page.destroy();
            }
            try { if (listener != null) listener.close(); } catch (IOException ignored) {}
            for (var link : links.values()) link.close();
            io.shutdownNow();
        }

        final class Link {
            final Socket socket;
            volatile Socket direct;
            final int id;
            final Semaphore window = new Semaphore(8);
            final BlockingQueue<byte[]> queue = new ArrayBlockingQueue<>(WEB_WINDOW);

            Link(Socket socket, int id) { this.socket = socket; this.id = id; }

            void start() {
                try {
                    Socket peer = connectLan();
                    if (peer != null) {
                        try (peer) {
                            activity.runOnUiThread(() -> route("局域网直连（TLS）"));
                            io.execute(() -> copy(socket, peer));
                            copy(peer, socket);
                        }
                        return;
                    }
                    if (closed || socket.isClosed()) return;
                    send("connect", id);
                    io.execute(this::read);
                    write();
                } catch (IOException | InterruptedException | RejectedExecutionException ignored) { close(); }
            }

            Socket connectLan() throws InterruptedException {
                if (lan == null) return null;
                try {
                    var candidate = lan.get();
                    // Never send a private address probe over mobile data if
                    // the default network changed after opening the page.
                    direct = local.getSocketFactory().createSocket();
                    if (!closed && !socket.isClosed()) {
                        Socket peer = candidate.connect(direct);
                        if (peer != null) return peer;
                    }
                } catch (ExecutionException | IOException | RuntimeException ignored) {}
                try { if (direct != null) direct.close(); } catch (IOException ignored) {}
                direct = null;
                return null;
            }

            void copy(Socket from, Socket to) {
                try {
                    var input = from.getInputStream();
                    var output = to.getOutputStream();
                    byte[] buffer = new byte[65536];
                    int length;
                    while (!closed && (length = input.read(buffer)) >= 0) output.write(buffer, 0, length);
                } catch (IOException ignored) {}
                finally { close(); }
            }

            void read() {
                try {
                    byte[] buffer = new byte[32768 + 4];
                    ByteBuffer.wrap(buffer).putInt(id);
                    var input = socket.getInputStream();
                    while (!closed && !socket.isClosed() && window.tryAcquire(60, TimeUnit.SECONDS)) {
                        int length = input.read(buffer, 4, buffer.length - 4);
                        if (length < 0) break;
                        byte[] packet = Arrays.copyOf(buffer, 4 + length);
                        activity.runOnUiThread(() -> { if (!closed && links.containsKey(id)) reply.postMessage(packet); });
                    }
                } catch (IOException | InterruptedException ignored) {}
                finally { close(); }
            }

            void write() {
                try {
                    var output = socket.getOutputStream();
                    while (!closed && !socket.isClosed()) {
                        byte[] packet = queue.take();
                        if (packet.length == 0) break;
                        output.write(packet, 4, packet.length - 4);
                        send("written", id);
                    }
                } catch (IOException | InterruptedException ignored) {}
                finally { close(); }
            }

            void close() {
                if (links.remove(id) == null) return;
                try { socket.close(); } catch (IOException ignored) {}
                Socket raw = direct;
                if (raw != null) {
                    try { raw.close(); } catch (IOException ignored) {}
                    return;
                }
                window.release();
                queue.offer(new byte[0]);
                send("end", id);
            }
        }
    }
}
