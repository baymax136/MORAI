package com.huivos.morai;

import static org.junit.Assert.*;
import org.junit.Test;

public class PetMenuPlacementTest {
    private PetMenuPlacement place(int x, int y) {
        return PetMenuPlacement.beside(360, 720, x, y, 82, 86, 120, 176, 6);
    }

    @Test public void anchorsAtThePetWithoutPushingItAwayFromCorners() {
        assertEquals(new PetMenuPlacement(88, 0, 120, 176), place(0, 0));
        assertEquals(new PetMenuPlacement(152, 544, 120, 176), place(278, 634));
        assertEquals(255, place(100, 300).y());
        assertEquals(188, place(100, 300).x());
    }

    @Test public void usesVerticalSpaceForWidePetsAndFitsShortScreens() {
        assertEquals(new PetMenuPlacement(120, 206, 120, 176),
            PetMenuPlacement.beside(360, 720, 60, 20, 240, 180, 120, 176, 6));
        assertEquals(new PetMenuPlacement(120, 318, 120, 176),
            PetMenuPlacement.beside(360, 720, 60, 500, 240, 180, 120, 176, 6));
        assertEquals(new PetMenuPlacement(0, 0, 90, 110),
            PetMenuPlacement.beside(90, 110, 0, 0, 90, 110, 120, 176, 6));
    }

    @Test public void staysBesideThePetAcrossAllNormalDragPositions() {
        for (int x = 0; x <= 278; x++) {
            for (int y = 0; y <= 634; y++) {
                var menu = place(x, y);
                assertTrue(menu.x() >= 0 && menu.x() + menu.width() <= 360);
                assertTrue(menu.y() >= 0 && menu.y() + menu.height() <= 720);
                assertTrue(menu.x() >= x + 82 || menu.x() + menu.width() <= x);
            }
        }
    }
}
