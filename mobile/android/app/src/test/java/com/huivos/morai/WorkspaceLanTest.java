package com.huivos.morai;

import static org.junit.Assert.*;
import java.io.IOException;
import java.net.InetAddress;
import java.net.Socket;
import java.net.SocketAddress;
import org.junit.Test;

public class WorkspaceLanTest {
    private static final String PIN = "AB".repeat(32);
    private static final String TOKEN = "a".repeat(32);

    @Test public void onlyLiteralPrivateAddressesOnTheCurrentSubnet() throws Exception {
        var phone = InetAddress.getByName("192.168.2.143");
        new WorkspaceLan(phone, 25, "192.168.2.130", 12345, PIN, TOKEN);
        for (String host : new String[]{"192.168.2.1", "192.168.2.143", "10.0.0.2", "127.0.0.1",
                "example.org", "192.168.2.150.example.org", "8.8.8.8", "::1"}) {
            assertThrows(IOException.class, () -> new WorkspaceLan(phone, 25, host, 12345, PIN, TOKEN));
        }
        assertThrows(IOException.class, () -> new WorkspaceLan(phone, 24, "192.168.2.130", 12345, "", TOKEN));
        assertThrows(IOException.class, () -> new WorkspaceLan(phone, 24, "192.168.2.130", 12345, PIN, ""));
    }

    @Test public void failedProbeDoesNotDelayEveryNewConnection() throws Exception {
        var route = new WorkspaceLan(InetAddress.getByName("10.0.3.5"), 23, "10.0.2.6", 12345, PIN, TOKEN);
        try (var socket = new Socket() {
            int attempts;
            @Override public void connect(SocketAddress address, int timeout) throws IOException {
                attempts++;
                assertTrue(timeout > 0 && timeout < 500);
                throw new IOException("unreachable");
            }
        }) {
            assertNull(route.connect(socket));
            assertNull(route.connect(socket));
            assertEquals(1, socket.attempts);
        }
    }
}
