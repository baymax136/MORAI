package com.huivos.morai;

import android.content.ActivityNotFoundException;
import android.net.Uri;
import android.os.Bundle;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.SeekBar;
import android.widget.TextView;
import android.widget.Toast;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.appcompat.app.AlertDialog;
import androidx.appcompat.app.AppCompatActivity;
import androidx.appcompat.widget.SwitchCompat;
import java.io.IOException;
import java.util.LinkedHashMap;
import java.util.Map;

public class TaskSoundsActivity extends AppCompatActivity {
    private final Map<String, Button> choices = new LinkedHashMap<>();
    private PetReminderSound preview;
    private String picking;
    private final ActivityResultLauncher<String[]> picker = registerForActivityResult(
        new ActivityResultContracts.OpenDocument(), this::importAudio);

    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        picking = saved == null ? null : saved.getString("picking");
        PetReminderSound.stopAlerts();
        preview = new PetReminderSound(this);
        ScrollView scroll = new ScrollView(this);
        LinearLayout fields = new LinearLayout(this);
        fields.setOrientation(LinearLayout.VERTICAL);
        int pad = Math.round(20 * getResources().getDisplayMetrics().density);
        fields.setPadding(pad, pad / 2, pad, pad);
        scroll.addView(fields);
        SwitchCompat enabled = new SwitchCompat(this);
        enabled.setText("任务提示音");
        enabled.setChecked(PetReminderSound.preferences(this).getBoolean("enabled", true));
        enabled.setOnCheckedChangeListener((v, checked) -> {
            PetReminderSound.preferences(this).edit().putBoolean("enabled", checked).apply();
            if (!checked) { preview.stop(); PetReminderSound.stopAlerts(); }
        });
        fields.addView(enabled);
        TextView hint = new TextView(this);
        hint.setText("聊天、系统通知和悬浮桌宠共用此设置。各项音量单独保存，0% 为静音。可导入 15 秒以内、最大 10 MB 的音频。");
        fields.addView(hint);
        addEvent(fields, "complete", "任务完成");
        addEvent(fields, "approval", "需要审批或回答");
        addEvent(fields, "error", "执行出错");
        new AlertDialog.Builder(this).setTitle("自定义提示音").setView(scroll)
            .setOnCancelListener(d -> finish()).setPositiveButton("完成", (d, which) -> finish()).show();
    }

    private Map<String, String> options(String event) {
        Map<String, String> items = new LinkedHashMap<>();
        items.put("jiang", "酱酱");
        for (int i = 1; i < PetReminderSound.LABELS.length; i++) items.put("pet" + i, PetReminderSound.LABELS[i]);
        String legacy = PetOverlaySettings.customSoundName(this);
        if (legacy != null) items.put("legacy", "原桌宠音频 · " + legacy);
        if (PetReminderSound.audioFile(this, event).isFile())
            items.put("file", PetReminderSound.preferences(this).getString(event + "Name", "自定义音频"));
        items.put("off", "静音");
        return items;
    }

    private void addEvent(LinearLayout fields, String event, String title) {
        TextView label = new TextView(this);
        label.setText(title);
        label.setPadding(0, Math.round(16 * getResources().getDisplayMetrics().density), 0, 0);
        fields.addView(label);
        LinearLayout row = new LinearLayout(this);
        fields.addView(row);
        Button choice = new Button(this);
        choices.put(event, choice);
        refresh(event);
        choice.setOnClickListener(v -> {
            var items = options(event);
            items.put("import", "导入或更换音频…");
            if (items.containsKey("file")) items.put("remove", "移除此项自定义音频");
            var keys = new java.util.ArrayList<>(items.keySet());
            new AlertDialog.Builder(this).setTitle(title).setSingleChoiceItems(items.values().toArray(new String[0]),
                keys.indexOf(PetReminderSound.selection(this, event)), (dialog, index) -> {
                    dialog.dismiss();
                    String mode = keys.get(index);
                    preview.stop();
                    if ("import".equals(mode)) {
                        picking = event;
                        try { picker.launch(new String[]{"audio/*"}); }
                        catch (ActivityNotFoundException error) { picking = null; toast("手机上没有可用的文件选择器。"); }
                        return;
                    }
                    if ("remove".equals(mode)) {
                        if (!PetReminderSound.audioFile(this, event).delete()) { toast("移除失败。"); return; }
                        mode = PetReminderSound.selection(this, event);
                        if ("file".equals(mode)) mode = event.equals("complete") ? "jiang" : "pet1";
                    }
                    PetReminderSound.preferences(this).edit().putString(event, mode).apply();
                    refresh(event);
                    preview.playEvent(event);
                }).show();
        });
        row.addView(choice, new LinearLayout.LayoutParams(0, -2, 1));
        Button listen = new Button(this);
        listen.setText("试听");
        listen.setOnClickListener(v -> preview.playEvent(event));
        row.addView(listen);
        addVolume(fields, event, title);
    }

    private void addVolume(LinearLayout fields, String event, String title) {
        var prefs = PetReminderSound.preferences(this);
        LinearLayout row = new LinearLayout(this);
        row.setGravity(android.view.Gravity.CENTER_VERTICAL);
        TextView label = new TextView(this);
        label.setText("音量");
        row.addView(label);
        SeekBar slider = new SeekBar(this);
        slider.setContentDescription(title + "音量");
        slider.setMax(100);
        slider.setProgress(PetReminderSound.volume(prefs, event));
        slider.setMinimumHeight(Math.round(44 * getResources().getDisplayMetrics().density));
        row.addView(slider, new LinearLayout.LayoutParams(0, -2, 1));
        TextView value = new TextView(this);
        value.setMinEms(3);
        value.setGravity(android.view.Gravity.END);
        value.setText(slider.getProgress() + "%");
        row.addView(value);
        fields.addView(row);
        slider.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener() {
            @Override public void onProgressChanged(SeekBar bar, int percent, boolean fromUser) {
                value.setText(percent + "%");
                if (!fromUser) return;
                preview.stop();
                PetReminderSound.saveVolume(prefs, event, percent);
            }
            @Override public void onStartTrackingTouch(SeekBar bar) { }
            @Override public void onStopTrackingTouch(SeekBar bar) {
                if (prefs.getBoolean("enabled", true)) preview.playEvent(event);
            }
        });
    }

    private void refresh(String event) {
        choices.get(event).setText(options(event).get(PetReminderSound.selection(this, event)));
    }

    private void importAudio(Uri uri) {
        String event = picking;
        picking = null;
        if (uri == null || !choices.containsKey(event)) return;
        choices.get(event).setEnabled(false);
        new Thread(() -> {
            PetCustomAudio.Draft draft = null;
            try {
                draft = PetCustomAudio.read(this, uri);
                PetCustomAudio.save(PetReminderSound.audioFile(this, event), draft);
                PetReminderSound.preferences(this).edit().putString(event, "file").putString(event + "Name", draft.name()).apply();
                runOnUiThread(() -> {
                    if (isDestroyed() || isFinishing()) return;
                    refresh(event);
                    choices.get(event).setEnabled(true);
                    if (hasWindowFocus()) preview.playEvent(event);
                });
            } catch (IOException | RuntimeException error) {
                if (draft != null) draft.file().delete();
                runOnUiThread(() -> {
                    if (isDestroyed() || isFinishing()) return;
                    choices.get(event).setEnabled(true);
                    toast(error instanceof IOException ? error.getMessage() : "无法导入音频。");
                });
            }
        }, "MORAI audio import").start();
    }

    private void toast(String message) { Toast.makeText(this, message, Toast.LENGTH_LONG).show(); }

    @Override protected void onSaveInstanceState(Bundle state) {
        super.onSaveInstanceState(state);
        state.putString("picking", picking);
    }

    @Override protected void onPause() { preview.stop(); super.onPause(); }
    @Override protected void onDestroy() { preview.release(); super.onDestroy(); }
}
