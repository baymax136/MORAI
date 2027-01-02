package com.huivos.morai;

import java.util.LinkedHashMap;

final class TaskSoundHistory {
    private final LinkedHashMap<String, Long> recent = new LinkedHashMap<>();

    boolean accept(String key, long now) {
        recent.entrySet().removeIf(entry -> now - entry.getValue() >= 120000);
        if (recent.containsKey(key)) return false;
        if (recent.size() >= 128) recent.remove(recent.keySet().iterator().next());
        recent.put(key, now);
        return true;
    }
}
