package com.huivos.morai;

import org.junit.Test;
import static org.junit.Assert.*;

public class ShareLinksTest {
    private static final String TOKEN = "ab_1".repeat(8);
    private static final String FRAGMENT = "#host_123." + "Q-".repeat(44) + "." + TOKEN + "." + TOKEN;

    @Test public void acceptsOnlyGuestUrlsForTheChooser() {
        assertTrue(ShareLinks.isGuestLink("https://morai.huivos.com/share.html" + FRAGMENT));
        assertTrue(ShareLinks.isGuestLink("https://relay.example.com:8790/share.html" + FRAGMENT));
        for (String host : new String[]{"10.0.0.5", "172.16.0.1", "172.31.255.17", "192.168.1.10"}) {
            assertTrue(ShareLinks.isGuestLink("http://" + host + ":3333/.morai-open/" + TOKEN));
        }
        for (String value : new String[]{null, "", "not a url", "intent://anything", "file:///share.html" + FRAGMENT,
                "https://morai.huivos.com/#mrelay=private", "https://user@host/share.html" + FRAGMENT,
                "https://host/share.html?key=secret" + FRAGMENT, "https://host/share.html" + FRAGMENT + "!",
                "http://host/share.html" + FRAGMENT, "http://127.0.0.1:1000/.morai-open/" + TOKEN,
                "http://172.32.0.1:2222/.morai-open/" + TOKEN, "http://192.168.1.1:2222/api/threads"}) {
            assertFalse(ShareLinks.isGuestLink(value));
        }
    }
}
