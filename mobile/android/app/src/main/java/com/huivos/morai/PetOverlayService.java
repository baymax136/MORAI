package com.huivos.morai;

import android.animation.Animator;
import android.animation.AnimatorListenerAdapter;
import android.animation.ValueAnimator;
import android.app.AppOpsManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.graphics.Point;
import android.graphics.Rect;
import android.graphics.drawable.GradientDrawable;
import android.hardware.display.DisplayManager;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.provider.Settings;
import android.util.DisplayMetrics;
import android.view.Display;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewConfiguration;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;
import java.util.LinkedHashSet;
import java.util.Set;
import java.util.concurrent.ThreadLocalRandom;
import java.util.function.Consumer;
import org.json.JSONObject;

public class PetOverlayService extends Service {
    private static final String CHANNEL = "morai-floating-pet";
    private static final String START = "com.huivos.morai.START_FLOATING_PET";
    private static final String STOP = "com.huivos.morai.STOP_FLOATING_PET";
    private static final int NOTIFICATION_ID = 9260;
    private static final int MENU_ITEM_HEIGHT = 44;
    private static final int DOCK_WIDTH = 24;
    private static final int DOCK_HEIGHT = 52;
    private static final Set<Runnable> visibilityListeners = new LinkedHashSet<>();
    private static volatile PetOverlayService visible;
    private static boolean editingSettings;
    private WindowManager windows;
    private WindowManager.LayoutParams position;
    private FrameLayout floatingPet;
    private TextView dockTab;
    private FrameLayout character;
    private PetOverlayWebView viewer;
    private LinearLayout menu;
    private ScrollView menuWindow;
    private WindowManager.LayoutParams menuPosition;
    private TextView lockButton;
    private boolean movementLocked;
    private JSONObject session = new JSONObject();
    private PetOverlaySettings settings;
    private ValueAnimator movement;
    private boolean touching;
    private int dockSide;
    private boolean docked;
    private boolean reminderVisible;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Runnable roam = this::startRoaming;
    private final Runnable tuck = () -> setDocked(true);
    private final Runnable expireReminder = () -> handleReminder("clear");
    private final AppOpsManager.OnOpChangedListener permissionListener = (op, pkg) -> {
        if (!Settings.canDrawOverlays(this)) stopSelf();
    };

    static boolean isShowing() { return visible != null; }

    static void show(Context context, String session, boolean manual) {
        Intent intent = new Intent(context, PetOverlayService.class).putExtra(PetOverlaySource.SESSION, session);
        if (manual) intent.setAction(START);
        ContextCompat.startForegroundService(context, intent);
    }

    static void disable(Context context) {
        PetOverlaySettings.setOverlayEnabled(context, false);
        context.stopService(new Intent(context, PetOverlayService.class));
    }

    static void addVisibilityListener(Runnable listener) { visibilityListeners.add(listener); }

    static void removeVisibilityListener(Runnable listener) { visibilityListeners.remove(listener); }

    private static void notifyVisibilityChanged() { visibilityListeners.forEach(Runnable::run); }

    static void settingsChanged() {
        if (visible == null) return;
        visible.settings = PetOverlaySettings.load(visible);
        visible.viewer.setSession(visible.session, visible.settings);
        if (!visible.settings.dockOnEdge()) {
            visible.dockSide = 0;
            visible.setDocked(false);
        }
        visible.cancelRoaming();
        visible.scheduleRoaming();
    }

    static void setEditingSettings(boolean editing) {
        editingSettings = editing;
        if (visible == null) return;
        visible.floatingPet.setVisibility(editing ? View.INVISIBLE : View.VISIBLE);
        if (editing) {
            visible.setMenuVisible(false);
            visible.cancelRoaming();
            visible.main.removeCallbacks(visible.tuck);
        }
        else {
            visible.scheduleRoaming();
            visible.scheduleDock();
        }
    }

    static void readMotionCatalog(Consumer<String> callback) {
        if (visible == null) callback.accept("{}");
        else visible.viewer.readMotionCatalog(callback);
    }

    static void updateSession(JSONObject session) {
        PetOverlayService pet = visible;
        if (pet != null) pet.main.post(() -> {
            if (visible == pet) pet.applySession(session);
        });
    }

    static void sendControl(JSONObject command) {
        PetOverlayService pet = visible;
        if (pet != null) pet.main.post(() -> {
            if (visible == pet && pet.session.optString("skin").equals(command.optString("skin")))
                pet.viewer.sendControl(command);
        });
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && STOP.equals(intent.getAction())) {
            PetOverlaySettings.setOverlayEnabled(this, false);
            stopSelf();
            return START_NOT_STICKY;
        }
        startForeground(NOTIFICATION_ID, notification());
        boolean manual = intent != null && START.equals(intent.getAction());
        if (!manual && !PetOverlaySettings.overlayEnabled(this)) { stopSelf(); return START_NOT_STICKY; }
        if (!Settings.canDrawOverlays(this)) { stopSelf(); return START_NOT_STICKY; }
        if (floatingPet != null) return START_NOT_STICKY;
        try {
            settings = PetOverlaySettings.load(this);
            String selection = intent == null ? null : intent.getStringExtra(PetOverlaySource.SESSION);
            JSONObject selected;
            try { selected = selection == null ? new JSONObject() : new JSONObject(selection); }
            catch (Exception error) { selected = new JSONObject(); }
            attachPet(selected);
            getSystemService(AppOpsManager.class).startWatchingMode(AppOpsManager.OPSTR_SYSTEM_ALERT_WINDOW, getPackageName(), permissionListener);
            if (manual) PetOverlaySettings.setOverlayEnabled(this, true);
            visible = this;
            notifyVisibilityChanged();
            scheduleRoaming();
        } catch (WindowManager.BadTokenException | SecurityException error) {
            Toast.makeText(this, "系统暂时无法显示桌宠，请检查悬浮窗权限。", Toast.LENGTH_LONG).show();
            stopSelf();
        }
        return START_NOT_STICKY;
    }

    private Notification notification() {
        NotificationChannel channel = new NotificationChannel(CHANNEL, "桌宠悬浮", NotificationManager.IMPORTANCE_LOW);
        getSystemService(NotificationManager.class).createNotificationChannel(channel);
        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, PetOverlayActivity.class), PendingIntent.FLAG_IMMUTABLE);
        PendingIntent stop = PendingIntent.getService(this, 0, new Intent(this, PetOverlayService.class).setAction(STOP), PendingIntent.FLAG_IMMUTABLE);
        return new NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_reminder).setContentTitle("MORAI 桌宠悬浮中")
            .setContentIntent(open).setOngoing(true).addAction(0, "关闭桌宠", stop).build();
    }

    private void attachPet(JSONObject selected) {
        Display display = getSystemService(DisplayManager.class).getDisplay(Display.DEFAULT_DISPLAY);
        Context context = createDisplayContext(display);
        if (Build.VERSION.SDK_INT >= 30) context = context.createWindowContext(WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY, null);
        windows = context.getSystemService(WindowManager.class);
        FrameLayout root = new FrameLayout(context);
        root.setBackgroundColor(Color.TRANSPARENT);
        character = new FrameLayout(context);
        viewer = new PetOverlayWebView(context, this::handleReminder);
        viewer.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
        character.addView(viewer, new FrameLayout.LayoutParams(-1, -1));
        var prefs = getSharedPreferences("morai-pet-position", MODE_PRIVATE);
        movementLocked = prefs.getBoolean("movementLocked", false);
        character.setOnClickListener(view -> performPetGesture("tap", 0));
        character.setOnLongClickListener(view -> {
            performPetGesture("hold", 3);
            return true;
        });
        root.addView(character, new FrameLayout.LayoutParams(-1, -1));

        menu = new LinearLayout(context);
        menu.setOrientation(LinearLayout.VERTICAL);
        menuWindow = new ScrollView(context);
        menuWindow.setBackground(pill(0xf022293b));
        menuWindow.addView(menu, new ScrollView.LayoutParams(-1, -2));
        menuWindow.setOnTouchListener((view, event) -> {
            if (event.getActionMasked() != MotionEvent.ACTION_OUTSIDE) return false;
            setMenuVisible(false);
            return true;
        });
        addMenuItem("返回会话", this::openMorai);
        lockButton = addMenuItem("", () -> {
            movementLocked = !movementLocked;
            savePosition();
            updateLockLabel();
            setMenuVisible(false);
        });
        updateLockLabel();
        addMenuItem("悬浮设置", this::openSettings);
        addMenuItem("关闭悬浮", () -> disable(this));

        dockTab = new TextView(context);
        dockTab.setGravity(Gravity.CENTER);
        dockTab.setTextColor(Color.WHITE);
        dockTab.setTextSize(21);
        dockTab.setBackground(pill(0xe6334056));
        dockTab.setContentDescription("显示贴边桌宠");
        dockTab.setVisibility(View.GONE);
        dockTab.setOnClickListener(view -> {
            setDocked(false);
            scheduleDock();
        });
        dockTab.setOnLongClickListener(view -> { openSettings(); return true; });
        root.addView(dockTab, new FrameLayout.LayoutParams(-1, -1));

        position = overlayParams(1, 1);
        dockSide = settings.dockOnEdge() ? Math.max(-1, Math.min(1, prefs.getInt("dockSide", 0))) : 0;
        docked = !movementLocked && dockSide != 0;
        // Clamp the saved anchor against the actual skin size in resize(), not the placeholder.
        position.x = prefs.getInt("x", Integer.MAX_VALUE);
        position.y = prefs.getInt("y", dp(148));
        View gestures = new View(context);
        gestures.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        character.addView(gestures, new FrameLayout.LayoutParams(-1, -1));
        gestures.setOnTouchListener(new View.OnTouchListener() {
            private final int touchSlop = ViewConfiguration.get(PetOverlayService.this).getScaledTouchSlop();
            private float startRawX, startRawY;
            private int startX, startY;
            private PetGesture gesture;
            private boolean awaitingSecond;
            private float lastX, lastY;
            private final Runnable single = () -> {
                awaitingSecond = false;
                if (visible == PetOverlayService.this && !editingSettings) character.performClick();
            };
            private final Runnable showMenu = () -> {
                if (gesture == PetGesture.PRESS && character.performLongClick()) gesture = PetGesture.LONG_PRESS;
            };

            private void classify(MotionEvent event) {
                int dx = Math.round(event.getRawX() - startRawX);
                int dy = Math.round(event.getRawY() - startRawY);
                gesture = gesture.move(dx, dy, touchSlop, movementLocked);
                if (gesture == PetGesture.DRAG) {
                    setMenuVisible(false);
                    moveWithinScreen(startX + dx, startY + dy);
                }
            }

            @Override
            public boolean onTouch(View view, MotionEvent event) {
                switch (event.getActionMasked()) {
                    case MotionEvent.ACTION_DOWN -> {
                        touching = true;
                        cancelRoaming();
                        main.removeCallbacks(tuck);
                        startRawX = event.getRawX(); startRawY = event.getRawY();
                        startX = position.x; startY = position.y;
                        gesture = PetGesture.PRESS;
                        main.postDelayed(showMenu, ViewConfiguration.getLongPressTimeout());
                    }
                    case MotionEvent.ACTION_MOVE -> {
                        classify(event);
                        if (gesture != PetGesture.PRESS) main.removeCallbacks(showMenu);
                    }
                    case MotionEvent.ACTION_UP -> {
                        touching = false;
                        main.removeCallbacks(showMenu);
                        classify(event);
                        if (gesture == PetGesture.DRAG) {
                            int right = Math.max(0, screenBounds().width() - position.width);
                            int threshold = dp(22);
                            dockSide = settings.dockOnEdge() && right > 0 && Math.min(position.x, right - position.x) <= threshold
                                ? (position.x <= right - position.x ? -1 : 1) : 0;
                            if (dockSide != 0 && !reminderVisible) setDocked(true);
                            savePosition();
                        } else if (gesture == PetGesture.PRESS) {
                            int slop = ViewConfiguration.get(PetOverlayService.this).getScaledDoubleTapSlop();
                            if (awaitingSecond && Math.hypot(startRawX - lastX, startRawY - lastY) <= slop) {
                                main.removeCallbacks(single);
                                awaitingSecond = false;
                                performPetGesture("twice", 1);
                            } else {
                                if (awaitingSecond) { main.removeCallbacks(single); single.run(); }
                                awaitingSecond = true;
                                lastX = startRawX; lastY = startRawY;
                                main.postDelayed(single, ViewConfiguration.getDoubleTapTimeout());
                            }
                        }
                        scheduleRoaming();
                        scheduleDock();
                    }
                    case MotionEvent.ACTION_CANCEL -> {
                        touching = false;
                        main.removeCallbacks(showMenu);
                        scheduleRoaming();
                        scheduleDock();
                    }
                    default -> { }
                }
                return true;
            }
        });
        if (editingSettings) root.setVisibility(View.INVISIBLE);
        applySession(selected);
        windows.addView(root, position);
        floatingPet = root;
    }

    private void savePosition() {
        // Resolve far edges against the next screen and skin size on restore.
        getSharedPreferences("morai-pet-position", MODE_PRIVATE).edit()
            .putInt("x", viewer.atRight() ? Integer.MAX_VALUE : position.x)
            .putInt("y", viewer.atBottom() ? Integer.MAX_VALUE : position.y)
            .putBoolean("movementLocked", movementLocked).putInt("dockSide", dockSide).apply();
    }

    private WindowManager.LayoutParams overlayParams(int width, int height) {
        var params = new WindowManager.LayoutParams(width, height, WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED, PixelFormat.TRANSLUCENT);
        params.gravity = Gravity.TOP | Gravity.LEFT;
        if (Build.VERSION.SDK_INT >= 30) {
            params.setFitInsetsTypes(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
            params.setFitInsetsIgnoringVisibility(true);
        }
        return params;
    }

    private void updateLockLabel() {
        lockButton.setText(movementLocked ? "解锁移动" : "锁定移动");
        character.setContentDescription(movementLocked ? "MORAI 桌宠，位置已锁定，长按打开菜单解锁"
            : "MORAI 桌宠，点按互动，拖动可移动，长按打开菜单");
    }

    private TextView addMenuItem(String label, Runnable action) {
        TextView item = new TextView(menu.getContext());
        item.setText(label);
        item.setTextSize(13);
        item.setTextColor(Color.WHITE);
        item.setGravity(Gravity.CENTER);
        item.setOnClickListener(view -> action.run());
        menu.addView(item, new LinearLayout.LayoutParams(-1, dp(MENU_ITEM_HEIGHT)));
        return item;
    }

    private void setMenuVisible(boolean show) {
        if (show == (menuPosition != null)) return;
        cancelRoaming();
        if (show) {
            menuPosition = overlayParams(1, 1);
            menuPosition.flags |= WindowManager.LayoutParams.FLAG_WATCH_OUTSIDE_TOUCH;
            positionMenu(screenBounds());
            menuWindow.scrollTo(0, 0);
            try {
                windows.addView(menuWindow, menuPosition);
            } catch (WindowManager.BadTokenException | SecurityException error) {
                menuPosition = null;
                stopSelf();
                return;
            }
        } else {
            menuPosition = null;
            windows.removeView(menuWindow);
        }
        scheduleRoaming();
        scheduleDock();
    }

    private void positionMenu(Rect bounds) {
        PetMenuPlacement place = PetMenuPlacement.beside(bounds.width(), bounds.height(),
            position.x, position.y, position.width, position.height,
            dp(120), dp(MENU_ITEM_HEIGHT) * menu.getChildCount(), dp(6));
        menuPosition.x = place.x();
        menuPosition.y = place.y();
        menuPosition.width = place.width();
        menuPosition.height = place.height();
    }

    private void applySession(JSONObject next) {
        if (floatingPet != null && session.toString().equals(next.toString()) && viewer.getUrl() != null) return;
        session = next;
        PetOverlaySettings.rememberLocalSession(this, session);
        resize();
        viewer.setSession(session, settings);
    }

    private void resize() {
        boolean live2d = session.optString("skin").startsWith("l2d-");
        double size = session.optDouble("size", 1);
        double scale = Double.isFinite(size) ? Math.max(0.3, Math.min(3.5, size)) : 1;
        double width = Math.max(1, session.optDouble("width", Math.round((live2d ? 136 : 78) * scale)));
        double height = Math.max(1, session.optDouble("height", Math.round((live2d ? 168 : 78) * scale)));
        Rect bounds = screenBounds();
        float density = getResources().getDisplayMetrics().density;
        double fit = Math.min(1, Math.min(bounds.width() / (width * density), bounds.height() / (height * density)));
        int frameWidth = Math.max(1, (int) Math.round(width * density * fit));
        int frameHeight = Math.max(1, (int) Math.round(height * density * fit));
        int windowWidth = docked ? dp(DOCK_WIDTH) : frameWidth;
        int windowHeight = docked ? dp(DOCK_HEIGHT) : frameHeight;
        boolean resizing = position.width != windowWidth || position.height != windowHeight;
        if (resizing) cancelRoaming();
        character.setLayoutParams(new FrameLayout.LayoutParams(frameWidth, frameHeight, Gravity.TOP | Gravity.CENTER_HORIZONTAL));
        character.setAlpha(docked ? 0f : 1f);
        character.setImportantForAccessibility(docked ? View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS : View.IMPORTANT_FOR_ACCESSIBILITY_AUTO);
        dockTab.setText(dockSide < 0 ? "›" : "‹");
        dockTab.setVisibility(docked ? View.VISIBLE : View.GONE);
        int x = position.x, y = position.y;
        if (!touching) {
            if (dockSide != 0) x = dockSide < 0 ? 0 : bounds.width() - windowWidth;
            else if (viewer.atRight()) x = bounds.width() - windowWidth;
            if (viewer.atBottom()) y = bounds.height() - windowHeight;
        }
        position.width = windowWidth;
        position.height = windowHeight;
        moveWithinScreen(x, y, bounds.width() - windowWidth, bounds.height() - windowHeight);
        if (menuPosition != null) {
            positionMenu(bounds);
            windows.updateViewLayout(menuWindow, menuPosition);
        }
        if (resizing) scheduleRoaming();
    }

    private void setDocked(boolean value) {
        if (docked == value) return;
        docked = value;
        resize();
    }

    private void scheduleDock() {
        main.removeCallbacks(tuck);
        if (visible == this && dockSide != 0 && !docked && !reminderVisible && !touching && !editingSettings
            && !movementLocked && menuPosition == null) main.postDelayed(tuck, 4500);
    }

    private void handleReminder(String event) {
        main.removeCallbacks(expireReminder);
        reminderVisible = !"clear".equals(event);
        if (reminderVisible) {
            main.removeCallbacks(tuck);
            if (docked) setDocked(false);
            if (!"approval".equals(event)) main.postDelayed(expireReminder, 10_000);
        } else scheduleDock();
    }

    private void performPetGesture(String key, int fallback) {
        int action = PetOverlaySettings.gesture(this, key, fallback);
        if (action == 0 || action == 1) viewer.tapPet();
        if (action == 0 || action == 2) openMorai();
        if (action == 3) setMenuVisible(menuPosition == null);
        if (action == 4) openSettings();
    }

    private void openSettings() {
        setMenuVisible(false);
        startActivity(new Intent(this, PetOverlayActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
    }

    private void openMorai() {
        setMenuVisible(false);
        Uri direct = MoraiAndroid.directUri(session.optString("directOrigin"));
        Intent open = direct != null
            ? new Intent(this, DirectActivity.class).setData(PetOverlaySource.conversationUri(session, direct))
                .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP)
            : new Intent(this, MainActivity.class).putExtra(PetOverlaySource.SESSION, session.toString());
        startActivity(open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
    }

    private GradientDrawable pill(int color) {
        GradientDrawable shape = new GradientDrawable();
        shape.setCornerRadius(dp(14));
        shape.setColor(color);
        return shape;
    }

    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }

    private Rect screenBounds() {
        if (Build.VERSION.SDK_INT >= 30) {
            var metrics = windows.getCurrentWindowMetrics();
            var insets = metrics.getWindowInsets().getInsetsIgnoringVisibility(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
            Rect bounds = metrics.getBounds();
            return new Rect(0, 0, bounds.width() - insets.left - insets.right, bounds.height() - insets.top - insets.bottom);
        }
        DisplayMetrics metrics = new DisplayMetrics();
        windows.getDefaultDisplay().getMetrics(metrics);
        return new Rect(0, 0, metrics.widthPixels, metrics.heightPixels);
    }

    private void moveWithinScreen(int x, int y) {
        Rect bounds = screenBounds();
        moveWithinScreen(x, y, bounds.width() - position.width, bounds.height() - position.height);
    }

    private void moveWithinScreen(int x, int y, int maxX, int maxY) {
        position.x = Math.max(0, Math.min(x, maxX));
        position.y = Math.max(0, Math.min(y, maxY));
        viewer.setEdges(edge(position.x, maxX), edge(position.y, maxY));
        if (floatingPet != null) windows.updateViewLayout(floatingPet, position);
    }

    private static int edge(int offset, int limit) {
        if (limit <= 0) return 0;
        return offset == 0 ? -1 : offset == limit ? 1 : 0;
    }

    private void scheduleRoaming() {
        main.removeCallbacks(roam);
        if (visible == this && dockSide == 0 && !touching && !editingSettings && !movementLocked && menuPosition == null
            && settings.movement() != PetOverlaySettings.FIXED) main.postDelayed(roam, settings.intervalMillis());
    }

    private void cancelRoaming() {
        main.removeCallbacks(roam);
        if (movement == null) return;
        ValueAnimator running = movement;
        movement = null;
        running.cancel();
    }

    private void startRoaming() {
        if (!getSystemService(PowerManager.class).isInteractive()) { scheduleRoaming(); return; }
        Rect screen = screenBounds();
        int maxX = Math.max(0, screen.width() - position.width);
        int maxY = Math.max(0, screen.height() - position.height);
        Rect area = new Rect(0, 0, maxX, maxY);
        int x = position.x, y = position.y;
        Point target;
        if (settings.movement() == PetOverlaySettings.EDGE) target = edgeTarget(area, x, y);
        else {
            ThreadLocalRandom random = ThreadLocalRandom.current();
            target = new Point(random.nextInt(area.left, area.right + 1), random.nextInt(area.top, area.bottom + 1));
        }
        double distance = Math.hypot(target.x - x, target.y - y);
        if (distance == 0) { scheduleRoaming(); return; }
        ValueAnimator animator = ValueAnimator.ofFloat(0f, 1f);
        animator.setDuration(Math.max(350, Math.min(3500, Math.round(distance * 1000 / dp(100)))));
        animator.addUpdateListener(value -> {
            float fraction = (float) value.getAnimatedValue();
            moveWithinScreen(Math.round(x + (target.x - x) * fraction), Math.round(y + (target.y - y) * fraction), maxX, maxY);
        });
        animator.addListener(new AnimatorListenerAdapter() {
            @Override public void onAnimationEnd(Animator animation) {
                if (movement != animator) return;
                movement = null;
                scheduleRoaming();
            }
        });
        movement = animator;
        animator.start();
    }

    private static Point edgeTarget(Rect area, int x, int y) {
        int insideX = Math.max(area.left, Math.min(area.right, x));
        int insideY = Math.max(area.top, Math.min(area.bottom, y));
        if (insideX != x || insideY != y) return new Point(insideX, insideY);
        if (y == area.top && x < area.right) return new Point(area.right, area.top);
        if (x == area.right && y < area.bottom) return new Point(area.right, area.bottom);
        if (y == area.bottom && x > area.left) return new Point(area.left, area.bottom);
        if (x == area.left) return new Point(area.left, area.top);
        int horizontal = Math.min(x - area.left, area.right - x);
        int vertical = Math.min(y - area.top, area.bottom - y);
        if (horizontal <= vertical) return new Point(x - area.left == horizontal ? area.left : area.right, y);
        return new Point(x, y - area.top == vertical ? area.top : area.bottom);
    }

    @Override
    public void onConfigurationChanged(Configuration configuration) {
        super.onConfigurationChanged(configuration);
        if (floatingPet != null) {
            cancelRoaming();
            resize();
            scheduleRoaming();
        }
    }

    @Override public IBinder onBind(Intent intent) { return null; }

    @Override
    public void onDestroy() {
        cancelRoaming();
        main.removeCallbacksAndMessages(null);
        getSystemService(AppOpsManager.class).stopWatchingMode(permissionListener);
        if (menuPosition != null && menuWindow.getParent() != null) windows.removeView(menuWindow);
        if (floatingPet != null && floatingPet.getParent() != null) windows.removeView(floatingPet);
        if (viewer != null) {
            character.removeView(viewer);
            viewer.destroy();
        }
        if (visible == this) {
            visible = null;
            notifyVisibilityChanged();
        }
        stopForeground(STOP_FOREGROUND_REMOVE);
        super.onDestroy();
    }
}
