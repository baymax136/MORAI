package com.huivos.morai;

import static org.junit.Assert.*;
import org.junit.Test;

public class PetGestureTest {
    @Test public void lockAllowsSmallTapJitterButConsumesSwipesUntilRelease() {
        assertEquals(PetGesture.PRESS, PetGesture.PRESS.move(-4, 8, 8, true));
        var swipe = PetGesture.PRESS.move(0, -9, 8, true);
        assertEquals(PetGesture.BLOCKED, swipe);
        assertEquals(PetGesture.BLOCKED, swipe.move(0, 0, 8, true));
        assertEquals(PetGesture.BLOCKED, PetGesture.PRESS.move(40, 0, 8, true));
    }

    @Test public void longPressNeverDragsAndANewUnlockedSwipeMovesNormally() {
        assertEquals(PetGesture.LONG_PRESS, PetGesture.LONG_PRESS.move(40, 30, 8, false));
        assertEquals(PetGesture.LONG_PRESS, PetGesture.LONG_PRESS.move(40, 30, 8, true));
        assertEquals(PetGesture.DRAG, PetGesture.PRESS.move(40, 30, 8, false));
        assertEquals(PetGesture.DRAG, PetGesture.DRAG.move(0, 0, 8, false));
    }
}
