package com.huivos.morai;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.provider.Settings;
import android.view.View;
import android.widget.ArrayAdapter;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.appcompat.app.AlertDialog;
import androidx.appcompat.app.AppCompatActivity;
import androidx.appcompat.widget.AppCompatSpinner;
import androidx.appcompat.widget.SwitchCompat;
import java.util.ArrayList;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

public class PetOverlayActivity extends AppCompatActivity {
    private boolean waitingForPermission;
    private final ActivityResultLauncher<Intent> permission = registerForActivityResult(
        new ActivityResultContracts.StartActivityForResult(), result -> {
            waitingForPermission = false;
            if (Settings.canDrawOverlays(this)) showPet();
            else finish();
        });

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        waitingForPermission = saved != null && saved.getBoolean("waitingForPermission");
        if (waitingForPermission) return;
        String catalog = getIntent().getStringExtra(PetOverlaySource.MOTION_CATALOG);
        if (catalog != null) showSettings(catalog);
        else PetOverlayService.readMotionCatalog(this::showSettings);
    }

    private void showSettings(String catalog) {
        if (isFinishing() || isDestroyed()) return;
        boolean showing = PetOverlayService.isShowing();
        PetOverlaySettings settings = PetOverlaySettings.load(this);
        ScrollView scroll = new ScrollView(this);
        LinearLayout fields = new LinearLayout(this);
        fields.setOrientation(LinearLayout.VERTICAL);
        fields.setPadding(dp(24), dp(8), dp(24), dp(12));
        scroll.addView(fields);
        TextView sizeHint = new TextView(this);
        sizeHint.setText("悬浮桌宠大小跟随 App 设置，开启后会在下次打开 MORAI 时自动恢复。");
        fields.addView(sizeHint);
        SwitchCompat dock = new SwitchCompat(this);
        dock.setText("贴边隐藏");
        dock.setChecked(settings.dockOnEdge());
        dock.setMinimumHeight(dp(48));
        fields.addView(dock, new LinearLayout.LayoutParams(-1, -2));
        TextView dockHint = new TextView(this);
        dockHint.setText("拖到屏幕左右边缘收起，收到任务提醒时展开。");
        fields.addView(dockHint);
        AppCompatSpinner tap = addChoice(fields, "单击", PetOverlaySettings.GESTURES, PetOverlaySettings.gesture(this, "tap", 0));
        AppCompatSpinner twice = addChoice(fields, "双击", PetOverlaySettings.GESTURES, PetOverlaySettings.gesture(this, "twice", 1));
        AppCompatSpinner hold = addChoice(fields, "长按", PetOverlaySettings.GESTURES, PetOverlaySettings.gesture(this, "hold", 3));
        AppCompatSpinner movement = addChoice(fields, "移动轨迹", PetOverlaySettings.MOVEMENTS, settings.movement());
        AppCompatSpinner interval = addChoice(fields, "移动间隔", PetOverlaySettings.intervalLabels(), settings.interval());
        addButton(fields, "自定义提示音", () -> startActivity(new Intent(this, TaskSoundsActivity.class)));
        AppCompatSpinner animation = addChoice(fields, "未指定动作时的动画", PetOverlaySettings.ANIMATIONS, settings.animation());
        Runnable saveMotions = addMotionChoices(fields, catalog);
        AlertDialog dialog = new AlertDialog.Builder(this).setTitle("悬浮设置")
            .setView(scroll)
            .setNegativeButton("取消", (popup, which) -> finish())
            .setOnCancelListener(popup -> finish())
            .setNeutralButton(showing ? "关闭悬浮" : "仅保存", null)
            .setPositiveButton(showing ? "保存" : "开启悬浮", null).show();
        View.OnClickListener save = button -> {
            boolean neutral = button == dialog.getButton(AlertDialog.BUTTON_NEUTRAL);
            if (showing && neutral) {
                PetOverlayService.disable(this);
                finish();
                return;
            }
            PetOverlaySettings.saveGestures(this, tap.getSelectedItemPosition(), twice.getSelectedItemPosition(), hold.getSelectedItemPosition());
            new PetOverlaySettings(movement.getSelectedItemPosition(), interval.getSelectedItemPosition(),
                animation.getSelectedItemPosition(), dock.isChecked()).save(this);
            saveMotions.run();
            PetOverlayService.settingsChanged();
            dialog.dismiss();
            if (showing || neutral) finish();
            else if (Settings.canDrawOverlays(this)) showPet();
            else requestOverlayPermission();
        };
        dialog.getButton(AlertDialog.BUTTON_NEUTRAL).setOnClickListener(save);
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(save);
    }

    private Button addButton(LinearLayout fields, String title, Runnable click) {
        Button button = new Button(this);
        button.setText(title);
        button.setOnClickListener(view -> click.run());
        fields.addView(button, new LinearLayout.LayoutParams(-2, -2));
        return button;
    }

    private Runnable addMotionChoices(LinearLayout fields, String data) {
        JSONObject catalog;
        try { catalog = new JSONObject(data == null ? "{}" : data); }
        catch (JSONException ignored) { catalog = new JSONObject(); }
        String skin = catalog.optString("skin");
        JSONArray choices = catalog.optJSONArray("choices");
        List<String> values = new ArrayList<>();
        List<String> labels = new ArrayList<>();
        values.add("");
        labels.add("自动");
        if (choices != null && skin.matches("[A-Za-z0-9_-]{1,128}")) {
            for (int i = 0; i < choices.length(); i++) {
                JSONObject choice = choices.optJSONObject(i);
                if (choice == null) continue;
                String value = choice.optString("value");
                if (value.isEmpty() || value.length() > 1024) continue;
                values.add(value);
                labels.add(choice.optString("label", value));
            }
        }

        TextView model = new TextView(this);
        model.setPadding(0, dp(16), 0, 0);
        model.setText(values.size() > 1 ? "模型动作 · " + catalog.optString("name", skin)
            : "当前没有可选的 Live2D 动作。模型加载后可在这里设置。");
        fields.addView(model);
        if (values.size() == 1) return () -> {};

        JSONObject saved = PetOverlaySettings.motions(this, skin);
        String[] titles = labels.toArray(new String[0]);
        AppCompatSpinner idle = addChoice(fields, "待机动作", titles, Math.max(0, values.indexOf(saved.optString("idle"))));
        AppCompatSpinner work = addChoice(fields, "工作动作", titles, Math.max(0, values.indexOf(saved.optString("working"))));
        AppCompatSpinner reminder = addChoice(fields, "提醒动作", titles, Math.max(0, values.indexOf(saved.optString("reminder"))));
        return () -> {
            try {
                JSONObject motions = new JSONObject().put("idle", values.get(idle.getSelectedItemPosition()))
                    .put("working", values.get(work.getSelectedItemPosition())).put("reminder", values.get(reminder.getSelectedItemPosition()));
                PetOverlaySettings.saveMotions(this, skin, motions);
            } catch (JSONException ignored) { }
        };
    }

    private AppCompatSpinner addChoice(LinearLayout fields, String label, String[] choices, int selected) {
        TextView title = new TextView(this);
        AppCompatSpinner input = new AppCompatSpinner(this);
        input.setId(View.generateViewId());
        title.setLabelFor(input.getId());
        title.setText(label);
        title.setPadding(0, dp(12), 0, 0);
        fields.addView(title);
        setChoices(input, choices, selected);
        input.setMinimumHeight(dp(48));
        fields.addView(input, new LinearLayout.LayoutParams(-1, -2));
        return input;
    }

    private void setChoices(AppCompatSpinner input, String[] choices, int selected) {
        ArrayAdapter<String> adapter = new ArrayAdapter<>(this, android.R.layout.simple_spinner_item, choices);
        adapter.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item);
        input.setAdapter(adapter);
        input.setSelection(selected);
    }


    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }

    @Override protected void onResume() {
        super.onResume();
        PetOverlayService.setEditingSettings(true);
    }

    @Override protected void onPause() {
        PetOverlayService.setEditingSettings(false);
        super.onPause();
    }

    private void requestOverlayPermission() {
        try {
            waitingForPermission = true;
            permission.launch(new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:" + getPackageName())));
        } catch (ActivityNotFoundException error) {
            Toast.makeText(this, "这个系统没有提供悬浮窗权限设置。", Toast.LENGTH_LONG).show();
            finish();
        }
    }

    private void showPet() {
        try { PetOverlayService.show(this, getIntent().getStringExtra(PetOverlaySource.SESSION), true); }
        catch (IllegalStateException | SecurityException error) {
            Toast.makeText(this, "无法开启悬浮窗，请在 MORAI 前台重试。", Toast.LENGTH_LONG).show();
        }
        finish();
    }

    @Override
    protected void onSaveInstanceState(Bundle state) {
        super.onSaveInstanceState(state);
        state.putBoolean("waitingForPermission", waitingForPermission);
    }
}
