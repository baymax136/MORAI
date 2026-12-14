package com.huivos.morai;

import android.content.Context;
import android.content.SharedPreferences;
import org.json.JSONObject;

record PetOverlaySettings(int movement, int interval, int animation, boolean dockOnEdge, int sound) {
    static final int FIXED = 0;
    static final int EDGE = 1;
    static final String[] MOVEMENTS = {"固定位置", "沿屏幕边缘巡游", "屏幕内随机漫步"};
    static final String[] ANIMATIONS = {"跟随会话状态", "工作时随机播放 Live2D 动作", "只播放待机动画"};
    private static final String[] ANIMATION_MODES = {"follow", "random", "idle"};
    private static final int[] INTERVALS = {5, 10, 20, 30, 60};

    static PetOverlaySettings load(Context context) {
        SharedPreferences preferences = preferences(context);
        int soundCount = PetReminderSound.LABELS.length + (PetCustomAudio.savedFile(context).isFile() ? 1 : 0);
        return new PetOverlaySettings(
            selected(preferences.getInt("movement", FIXED), MOVEMENTS.length, FIXED),
            selected(preferences.getInt("interval", 1), INTERVALS.length, 1),
            selected(preferences.getInt("animation", 0), ANIMATIONS.length, 0),
            preferences.getBoolean("dockOnEdge", false),
            selected(preferences.getInt("sound", PetReminderSound.DEFAULT), soundCount, PetReminderSound.DEFAULT));
    }

    void save(Context context, String customSoundName) {
        preferences(context).edit().putInt("movement", movement).putInt("interval", interval)
            .putInt("animation", animation).putBoolean("dockOnEdge", dockOnEdge).putInt("sound", sound)
            .putString("customSoundName", customSoundName).apply();
    }

    static String customSoundName(Context context) {
        return PetCustomAudio.savedFile(context).isFile() ? preferences(context).getString("customSoundName", "自定义音频") : null;
    }

    static JSONObject motions(Context context, String skin) {
        try { return new JSONObject(preferences(context).getString("motions:" + skin, "{}")); }
        catch (Exception ignored) { return new JSONObject(); }
    }

    static void saveMotions(Context context, String skin, JSONObject motions) {
        preferences(context).edit().putString("motions:" + skin, motions.toString()).apply();
    }

    static boolean overlayEnabled(Context context) {
        return preferences(context).getBoolean("overlayEnabled", false);
    }

    static void setOverlayEnabled(Context context, boolean enabled) {
        preferences(context).edit().putBoolean("overlayEnabled", enabled).apply();
    }

    static JSONObject rememberedLocalSession(Context context) {
        String saved = preferences(context).getString("localSession", "");
        if (saved.isEmpty()) return null;
        try { return new JSONObject(saved); } catch (Exception ignored) { return null; }
    }

    static void rememberLocalSession(Context context, JSONObject session) {
        SharedPreferences.Editor editor = preferences(context).edit();
        // Public-relay profiles carry credentials and are restored by the paired WebView.
        if (session.optJSONObject("profile") != null) editor.remove("localSession");
        else editor.putString("localSession", session.toString());
        editor.apply();
    }

    static String[] intervalLabels() {
        String[] labels = new String[INTERVALS.length];
        for (int i = 0; i < INTERVALS.length; i++) labels[i] = INTERVALS[i] + " 秒";
        return labels;
    }

    long intervalMillis() { return INTERVALS[interval] * 1000L; }

    String animationMode() { return ANIMATION_MODES[animation]; }

    static final String[] GESTURES = {"动作并返回对话", "仅触发动作", "仅返回对话", "显示菜单", "悬浮设置", "无操作"};

    static int gesture(Context context, String name, int fallback) {
        return selected(preferences(context).getInt(name, fallback), GESTURES.length, fallback);
    }

    static void saveGestures(Context context, int tap, int twice, int hold) {
        preferences(context).edit().putInt("tap", tap).putInt("twice", twice).putInt("hold", hold).apply();
    }

    private static SharedPreferences preferences(Context context) {
        return context.getSharedPreferences("morai-pet-overlay-settings", Context.MODE_PRIVATE);
    }

    private static int selected(int value, int count, int fallback) {
        return value >= 0 && value < count ? value : fallback;
    }
}
