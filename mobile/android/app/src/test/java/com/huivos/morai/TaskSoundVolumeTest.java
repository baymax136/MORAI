package com.huivos.morai;

import static org.junit.Assert.*;
import android.content.SharedPreferences;
import java.lang.reflect.Proxy;
import java.util.HashMap;
import org.junit.Test;

public class TaskSoundVolumeTest {
    @Test public void volumesAreIndependentAndPreserveSelectedAudio() {
        var values = new HashMap<String, Object>();
        values.put("approval", "file");
        values.put("approvalName", "custom.wav");
        var prefs = (SharedPreferences) Proxy.newProxyInstance(getClass().getClassLoader(),
            new Class<?>[]{SharedPreferences.class, SharedPreferences.Editor.class},
            (proxy, method, args) -> switch (method.getName()) {
                case "edit" -> proxy;
                case "getInt" -> values.getOrDefault(args[0], args[1]);
                case "putInt" -> { values.put((String) args[0], args[1]); yield proxy; }
                case "apply" -> null;
                default -> throw new AssertionError(method.getName());
            });
        assertEquals(85, PetReminderSound.volume(prefs, "approval"));
        PetReminderSound.saveVolume(prefs, "complete", 0);
        PetReminderSound.saveVolume(prefs, "approval", 37);
        PetReminderSound.saveVolume(prefs, "error", 100);
        assertEquals(0, PetReminderSound.volume(prefs, "complete"));
        assertEquals(37, PetReminderSound.volume(prefs, "approval"));
        assertEquals(100, PetReminderSound.volume(prefs, "error"));
        assertEquals("file", values.get("approval"));
        assertEquals("custom.wav", values.get("approvalName"));
        PetReminderSound.saveVolume(prefs, "approval", -1);
        assertEquals(0, PetReminderSound.volume(prefs, "approval"));
        PetReminderSound.saveVolume(prefs, "approval", 120);
        assertEquals(100, PetReminderSound.volume(prefs, "approval"));
    }
}
