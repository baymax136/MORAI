package com.huivos.morai;

import org.junit.Test;
import static org.junit.Assert.*;

public class WorkspaceTabTest {
    @Test public void tapJitterAndDragReturningToStart() {
        var position = new WorkspaceWeb.TabPosition(1, 0);
        position.down(280, 15);
        position.move(277, 19, 8, 300, 600);
        assertFalse(position.dragging);
        assertEquals(1f, position.x, 0f);
        position.move(130, 165, 8, 300, 600);
        assertTrue(position.dragging);
        assertEquals(.5f, position.x, .001f);
        assertEquals(.25f, position.y, .001f);
        position.move(280, 15, 8, 300, 600);
        assertTrue(position.dragging);
        position.down(280, 15);
        assertFalse(position.dragging);
    }

    @Test public void staysInBoundsAndHandlesResize() {
        var position = new WorkspaceWeb.TabPosition(-1, 2);
        assertEquals(0f, position.x, 0f);
        assertEquals(1f, position.y, 0f);
        position.down(0, 400);
        position.move(500, -200, 8, 200, 400);
        assertEquals(1f, position.x, 0f);
        assertEquals(0f, position.y, 0f);
        position.down(200, 0);
        position.move(0, 200, 8, 0, 0);
        assertEquals(1f, position.x, 0f);
        assertEquals(0f, position.y, 0f);
    }
}
