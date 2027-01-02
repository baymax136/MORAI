package com.huivos.morai;

import static org.junit.Assert.*;
import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.HexFormat;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class GroupApkTest {
    @Rule public TemporaryFolder folder = new TemporaryFolder();

    private GroupApk artifact(byte[] bytes) throws Exception {
        String hash = HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
        return new GroupApk(hash, bytes.length, "0.1.34", 34);
    }

    @Test public void resumesOnlyCompleteBlocksAndChecksWholeApk() throws Exception {
        File file = folder.newFile("test.apk");
        byte[] bytes = new byte[GroupApk.BLOCK + 31];
        Arrays.fill(bytes, (byte) 19);
        GroupApk item = artifact(bytes);
        assertEquals(0, item.resume(file));
        byte[] head = Arrays.copyOf(bytes, GroupApk.BLOCK);
        assertThrows(IOException.class, () -> item.append(file, 0, Arrays.copyOf(head, head.length - 1)));
        assertEquals(head.length, item.append(file, 0, head));
        assertThrows(IOException.class, () -> item.append(file, 0, head));
        Files.write(file.toPath(), Arrays.copyOf(bytes, bytes.length - 3));
        assertEquals(head.length, item.resume(file));
        assertThrows(IOException.class, () -> item.verify(file));
        assertEquals(bytes.length, item.append(file, head.length, Arrays.copyOfRange(bytes, head.length, bytes.length)));
        item.verify(file);
        bytes[0] ^= 1;
        Files.write(file.toPath(), bytes);
        assertThrows(IOException.class, () -> item.verify(file));
        Files.write(file.toPath(), Arrays.copyOf(bytes, bytes.length + 1));
        assertEquals(0, item.resume(file));
    }

    @Test public void onlyTheInstalledVersionCanCompleteABatch() throws Exception {
        GroupApk apk = artifact(new byte[]{1, 2, 3});
        assertFalse(apk.current("0.1.33", 33));
        assertFalse(apk.current("0.1.33", 34));
        assertTrue(apk.current("0.1.34", 34));
        assertTrue(apk.current("0.1.35", 35));
        assertThrows(IllegalArgumentException.class, () -> new GroupApk("../bad", 5, "0.1.35", 35));
        assertThrows(IllegalArgumentException.class, () -> new GroupApk(apk.sha(), 0, "0.1.35", 35));
        assertThrows(IllegalArgumentException.class, () -> new GroupApk(apk.sha(), AndroidRelease.MAX_BYTES + 1, "0.1.35", 35));
        assertThrows(IllegalArgumentException.class, () -> new GroupApk(apk.sha(), 3, "0.1.35.apk", 35));
    }
}
