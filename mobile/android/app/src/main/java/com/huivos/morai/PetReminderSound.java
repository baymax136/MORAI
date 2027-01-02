package com.huivos.morai;

import android.content.Context;
import android.content.SharedPreferences;
import android.media.AudioAttributes;
import android.media.MediaPlayer;
import android.media.SoundPool;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.util.HashSet;
import java.util.Set;

final class PetReminderSound {
    static final String[] LABELS = {"静音", "清脆铃声", "柔和双音", "短促提示", "木琴三音", "玻璃风铃",
        "轻敲木块", "电子跃音", "游戏金币", "上扬和弦", "水滴双响", "晨间铃音"};
    static final int DEFAULT = 1;
    static final int CUSTOM = LABELS.length;
    private final AudioAttributes attributes = new AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_NOTIFICATION)
        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build();

    private final Context context;
    private final SoundPool pool;
    private final int[] samples;
    private final Set<Integer> ready = new HashSet<>();
    private int pending;
    private int stream;
    private String currentEvent;
    private float gain;
    private MediaPlayer customPlayer;
    private int jiang;

    PetReminderSound(Context context) {
        this.context = context.getApplicationContext();
        pool = new SoundPool.Builder().setMaxStreams(1).setAudioAttributes(attributes).build();
        pool.setOnLoadCompleteListener((soundPool, sample, status) -> {
            if (status == 0) ready.add(sample);
            if (pending == sample) {
                pending = 0;
                if (status == 0) playSample(sample);
            }
        });
        samples = new int[]{0, pool.load(context, R.raw.pet_reminder_bell, 1),
            pool.load(context, R.raw.pet_reminder_soft, 1), pool.load(context, R.raw.pet_reminder_short, 1),
            pool.load(context, R.raw.pet_reminder_marimba, 1), pool.load(context, R.raw.pet_reminder_glass, 1),
            pool.load(context, R.raw.pet_reminder_wood, 1), pool.load(context, R.raw.pet_reminder_synth, 1),
            pool.load(context, R.raw.pet_reminder_coin, 1), pool.load(context, R.raw.pet_reminder_chord, 1),
            pool.load(context, R.raw.pet_reminder_drop, 1), pool.load(context, R.raw.pet_reminder_morning, 1)};
    }

    private static PetReminderSound shared;
    private static final TaskSoundHistory recent = new TaskSoundHistory();

    static SharedPreferences preferences(Context context) {
        return context.getSharedPreferences("morai-task-sounds", 0);
    }

    static int volume(SharedPreferences prefs, String event) {
        // Before per-event controls both native players used 0.85.
        return Math.max(0, Math.min(100, prefs.getInt(event + "Volume", 85)));
    }

    static void saveVolume(SharedPreferences prefs, String event, int percent) {
        prefs.edit().putInt(event + "Volume", Math.max(0, Math.min(100, percent))).apply();
        if (shared != null && event.equals(shared.currentEvent)) shared.stop();
    }

    static File audioFile(Context context, String event) {
        return new File(context.getFilesDir(), "task-" + event);
    }

    static String selection(Context context, String event) {
        String mode = preferences(context).getString(event, "");
        if (!mode.isEmpty() && !mode.equals("tone")) return mode;
        int old = PetOverlaySettings.legacySound(context);
        if (old == 0) return "off";
        if (mode.isEmpty() && event.equals("complete")) return "jiang";
        return old == CUSTOM ? "legacy" : "pet" + old;
    }

    // Both WebViews dispatch on the main thread. Keep only recent task identities.
    static void notifyOnce(Context context, org.json.JSONObject data) {
        String event = data.optString("event");
        String key = data.optString("dedupKey");
        if (!event.matches("complete|approval|error") || key.isEmpty()) return;
        if (!recent.accept(key, android.os.SystemClock.elapsedRealtime())) return;
        if (!preferences(context).getBoolean("enabled", true)) return;
        if (shared == null) shared = new PetReminderSound(context.getApplicationContext());
        shared.playEvent(event);
    }

    static void stopAlerts() {
        if (shared != null) shared.stop();
    }

    void playEvent(String event) {
        String mode = selection(context, event);
        int level = volume(preferences(context), event);
        if ("off".equals(mode) || level == 0) {
            if (event.equals(currentEvent)) stop();
            return;
        }
        stop();
        currentEvent = event;
        gain = level / 100f;
        int fallback = DEFAULT;
        if ("legacy".equals(mode)) { play(CUSTOM); return; }
        if (mode.matches("pet[0-9]{1,2}")) { play(Integer.parseInt(mode.substring(3))); return; }
        if ("file".equals(mode)) {
            playCustom(audioFile(context, event), () -> play(fallback));
        } else if ("jiang".equals(mode)) {
            if (jiang == 0) {
                try (var asset = context.getAssets().openFd("public/task-complete.mp3")) {
                    jiang = pool.load(asset, 1);
                } catch (IOException ignored) { }
            }
            if (jiang == 0) play(fallback);
            else if (ready.contains(jiang)) playSample(jiang);
            else pending = jiang;
        } else play(fallback);
    }

    private void play(int choice) {
        if (choice == CUSTOM) {
            playCustom(PetCustomAudio.savedFile(context), () -> play(DEFAULT));
        } else if (choice > 0 && choice < samples.length) {
            int sample = samples[choice];
            if (ready.contains(sample)) playSample(sample);
            else pending = sample;
        }
    }

    private void playCustom(File file, Runnable onError) {
        MediaPlayer player = new MediaPlayer();
        customPlayer = player;
        try (FileInputStream input = new FileInputStream(file)) {
            player.setAudioAttributes(attributes);
            player.setDataSource(input.getFD());
            player.setVolume(gain, gain);
            player.setOnPreparedListener(prepared -> {
                if (customPlayer == prepared) prepared.start();
            });
            player.setOnCompletionListener(completed -> {
                if (customPlayer == completed) stop();
            });
            player.setOnErrorListener((failed, what, extra) -> {
                if (customPlayer == failed) {
                    stop();
                    onError.run();
                }
                return true;
            });
            player.prepareAsync();
        } catch (IOException | RuntimeException error) {
            stop();
            onError.run();
        }
    }

    void stop() {
        pending = 0;
        if (stream != 0) {
            pool.stop(stream);
            stream = 0;
        }
        if (customPlayer != null) {
            customPlayer.release();
            customPlayer = null;
        }
    }

    private void playSample(int sample) { stream = pool.play(sample, gain, gain, 1, 0, 1f); }

    void release() {
        stop();
        pool.setOnLoadCompleteListener(null);
        pool.release();
    }
}
