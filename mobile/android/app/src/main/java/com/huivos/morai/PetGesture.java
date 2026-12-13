package com.huivos.morai;

enum PetGesture {
    PRESS, DRAG, BLOCKED, LONG_PRESS;

    // Once a swipe is recognized it must not turn into a tap when the finger returns.
    PetGesture move(int dx, int dy, int slop, boolean locked) {
        if (this != PRESS || (Math.abs(dx) <= slop && Math.abs(dy) <= slop)) return this;
        return locked ? BLOCKED : DRAG;
    }
}
