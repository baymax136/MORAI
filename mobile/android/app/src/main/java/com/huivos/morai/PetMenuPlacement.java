package com.huivos.morai;

/** All coordinates are relative to the usable display, excluding system bars. */
record PetMenuPlacement(int x, int y, int width, int height) {
    static PetMenuPlacement beside(int screenWidth, int screenHeight, int x, int y,
            int petWidth, int petHeight, int menuWidth, int menuHeight, int gap) {
        int width = Math.min(menuWidth, screenWidth);
        int height = Math.min(menuHeight, screenHeight);
        int right = screenWidth - x - petWidth;
        int below = screenHeight - y - petHeight;
        int left = x + (petWidth - width) / 2;
        int top = y + (petHeight - height) / 2;
        if (Math.max(x, right) >= width) {
            left = right >= x ? x + petWidth + gap : x - width - gap;
        } else if (Math.max(y, below) >= height) {
            top = below >= y ? y + petHeight + gap : y - height - gap;
        } else {
            // Oversized pets may leave no free side. Minimize overlap without moving the pet.
            if ((long) Math.max(x, right) * height >= (long) Math.max(y, below) * width) {
                left = right >= x ? screenWidth - width : 0;
            } else {
                top = below >= y ? screenHeight - height : 0;
            }
        }
        return new PetMenuPlacement(Math.max(0, Math.min(left, screenWidth - width)),
            Math.max(0, Math.min(top, screenHeight - height)), width, height);
    }
}
