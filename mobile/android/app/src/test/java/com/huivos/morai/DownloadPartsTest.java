package com.huivos.morai;

import static org.junit.Assert.*;
import java.io.*;
import java.util.zip.ZipInputStream;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class DownloadPartsTest {
    @Rule public TemporaryFolder folder = new TemporaryFolder();
    private static final String TAG = "\"v1\"";
    private final byte[] data = {11, 22, 33, 44, 55};

    @Test public void resumeFromDiskWithSameValidatorOnly() throws Exception {
        File dir = folder.newFolder();
        try (var task = new DownloadParts.Part(dir, 0)) {
            task.begin(0, 5, TAG);
            task.write(new byte[]{11, 22});
        }
        var next = new DownloadParts.Part(dir, 0);
        assertEquals(2, next.offset);
        assertEquals(5, next.length);
        assertEquals(TAG, next.tag);
        assertThrows(IOException.class, () -> next.begin(0, 5, TAG));
        assertThrows(IOException.class, () -> next.begin(2, 6, TAG));
        assertThrows(IOException.class, () -> next.begin(2, 5, "\"v2\""));
        next.begin(2, 5, TAG);
        assertThrows(IOException.class, () -> next.write(data));
        next.write(new byte[]{33, 44, 55});
        next.finish();
        var output = new ByteArrayOutputStream();
        DownloadParts.publish(new DownloadParts.Part[]{new DownloadParts.Part(dir, 0)}, null, output, () -> false);
        assertArrayEquals(data, output.toByteArray());
        DownloadParts.clear(dir);
        assertFalse(dir.exists());
    }

    @Test public void partialOldServerOrWeakTagRestarts() throws Exception {
        for (String tag : new String[]{"", "W/\"weak\""}) {
            File dir = folder.newFolder();
            try (var task = new DownloadParts.Part(dir, 0)) {
                task.begin(0, 9, tag);
                task.write(data);
                assertThrows(IOException.class, task::finish);
            }
            var next = new DownloadParts.Part(dir, 0);
            assertEquals(0, next.offset);
            assertFalse(next.complete());
        }
    }

    @Test public void completeEntriesSurvivePauseButIncompleteZipCannotBeSaved() throws Exception {
        File dir = folder.newFolder();
        var first = new DownloadParts.Part(dir, 0);
        first.begin(0, 5, TAG);
        first.write(data);
        first.finish();
        var parts = new DownloadParts.Part[]{new DownloadParts.Part(dir, 0), new DownloadParts.Part(dir, 1)};
        assertTrue(parts[0].complete());
        String[] paths = {"目录/完整.bin", "空.txt"};
        var bytes = new ByteArrayOutputStream();
        assertThrows(IOException.class, () -> DownloadParts.publish(parts, paths, bytes, () -> false));
        assertEquals(0, bytes.size());
        parts[1].begin(0, 0, "");
        parts[1].finish();
        DownloadParts.publish(parts, paths, bytes, () -> false);
        try (var zip = new ZipInputStream(new ByteArrayInputStream(bytes.toByteArray()))) {
            assertEquals(paths[0], zip.getNextEntry().getName());
            assertArrayEquals(data, zip.readAllBytes());
            assertEquals(paths[1], zip.getNextEntry().getName());
            assertEquals(-1, zip.read());
            assertNull(zip.getNextEntry());
        }
        assertThrows(InterruptedIOException.class, () -> DownloadParts.publish(parts, paths, bytes, () -> true));
        for (String path : new String[]{"../a", "/a", "C:/a", "a\\b", "a/b/../c", "a//b", "空.txt"}) {
            assertThrows(IOException.class, () -> DownloadParts.publish(parts, new String[]{path, "空.txt"}, bytes, () -> false));
        }
    }
}
