package com.huivos.morai;

import static org.junit.Assert.*;
import org.junit.Test;

public class TaskSoundHistoryTest {
    @Test public void chatAndPetShareOneAlertPerEventAndTurn() {
        var history = new TaskSoundHistory();
        assertTrue(history.accept("a:complete:1", 0));
        assertFalse(history.accept("a:complete:1", 25));
        assertTrue(history.accept("a:approval:2", 26));
        assertTrue(history.accept("a:complete:2", 27));
        assertTrue(history.accept("b:complete:1", 28));
        assertTrue(history.accept("a:complete:1", 120000));
    }
}
