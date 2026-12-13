package com.huivos.morai;

import static org.junit.Assert.*;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import org.junit.Test;

public class AndroidReleaseTest {
    private static final String PATH = "/downloads/android/0.1.11-20261213/MORAI-Android-0.1.11-Debug.apk";
    private static final String SHA = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

    @Test public void selectsHighestOfficialVersionAndMatchesExactFilename() throws Exception {
        String link = "<a href=\"" + PATH + "\">下载</a>";
        AndroidRelease release = AndroidRelease.latest(link + link.replace("0.1.11", "0.1.9"));
        assertEquals("0.1.11", release.version());
        assertTrue(release.newerThan("0.1.9"));
        assertFalse(release.newerThan("0.1.11"));
        assertFalse(release.newerThan("0.2.0"));
        assertEquals("/downloads/android/0.1.11-20261213/SHA256SUMS.txt", release.checksumPath());
        assertEquals(SHA, release.checksum(SHA + "  MORAI-Android-0.1.11-Debug.apk\r\n"));
        assertThrows(IOException.class, () -> release.checksum(SHA + "  MORAI-Android-0.1.9-Debug.apk"));
        assertThrows(IOException.class, () -> AndroidRelease.latest("<a href='https://other.example" + PATH + "'>"));
        assertThrows(IOException.class, () -> AndroidRelease.latest(link.replace("0.1.11-20261213", "..")));
    }

    @Test public void prefersOssButKeepsChecksumOnOfficialSite() throws Exception {
        String legacy = "<a href=\"" + PATH + "\"></a>";
        String oss = legacy.replace(PATH, AndroidRelease.OSS + PATH);
        for (String page : new String[]{oss, legacy + oss, oss + legacy}) {
            AndroidRelease release = AndroidRelease.latest(page);
            assertTrue(release.oss());
            assertEquals(PATH, release.path());
            assertEquals("/downloads/android/0.1.11-20261213/SHA256SUMS.txt", release.checksumPath());
        }
        assertThrows(IOException.class, () -> AndroidRelease.latest(oss.replace("xwksj.com", "xwksj.com.example")));
    }

    @Test public void verifiesTheFullDownloadAndRejectsTruncationAndChanges() throws Exception {
        byte[] bytes = "abc".getBytes(StandardCharsets.UTF_8);
        ByteArrayOutputStream output = new ByteArrayOutputStream();
        AndroidRelease.copyVerified(new ByteArrayInputStream(bytes), output, 3, SHA, n -> {});
        assertArrayEquals(bytes, output.toByteArray());
        assertThrows(IOException.class, () -> AndroidRelease.copyVerified(new ByteArrayInputStream(bytes), null, 4, SHA, n -> {}));
        bytes[0]++;
        assertThrows(IOException.class, () -> AndroidRelease.copyVerified(new ByteArrayInputStream(bytes), null, 3, SHA, n -> {}));
    }
}
