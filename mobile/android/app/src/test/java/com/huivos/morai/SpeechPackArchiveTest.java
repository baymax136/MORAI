package com.huivos.morai;

import static org.junit.Assert.*;
import java.io.*;
import org.apache.commons.compress.archivers.tar.*;
import org.apache.commons.compress.compressors.bzip2.BZip2CompressorOutputStream;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class SpeechPackArchiveTest {
    @Rule public TemporaryFolder tmp = new TemporaryFolder();
    @Test public void onlyPublishCompleteModelAndHandleCancellation() throws Exception {
        File archive = tmp.newFile(), dest = new File(tmp.getRoot(), "installed");
        for (int n : new int[]{4, 5}) {
            try (var tar = new TarArchiveOutputStream(new BZip2CompressorOutputStream(new FileOutputStream(archive)))) {
                for (int i = -1; i < n; i++) {
                    var entry = new TarArchiveEntry(i < 0 ? "../../escaped" : "model/" + SpeechPackArchive.FILES[i]);
                    entry.setSize(1);
                    tar.putArchiveEntry(entry);
                    tar.write(1);
                    tar.closeArchiveEntry();
                }
                tar.finish();
            }
            assertThrows(IOException.class, () -> SpeechPackArchive.install(archive, dest, () -> true));
            if (n == 4) {
                assertThrows(IOException.class, () -> SpeechPackArchive.install(archive, dest, () -> false));
                assertFalse(dest.exists());
            } else {
                SpeechPackArchive.install(archive, dest, () -> false);
                assertTrue(SpeechPackArchive.ready(dest));
                assertEquals(5, dest.list().length);
            }
            assertFalse(new File(dest.getPath() + ".part").exists());
        }
    }
}
