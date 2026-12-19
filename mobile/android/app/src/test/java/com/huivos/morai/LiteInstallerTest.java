package com.huivos.morai;

import java.io.*;
import java.nio.file.Files;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import static org.junit.Assert.*;

public class LiteInstallerTest {
    @Rule public TemporaryFolder dir = new TemporaryFolder();
    private static final LiteInstaller.Entry[] TEST = { new LiteInstaller.Entry("tokens.txt", 3,
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad") };

    private static ByteArrayInputStream data(String name, String body) throws IOException {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        try (ZipOutputStream zip = new ZipOutputStream(bytes)) {
            zip.putNextEntry(new ZipEntry(name));
            zip.write(body.getBytes(java.nio.charset.StandardCharsets.UTF_8));
        }
        return new ByteArrayInputStream(bytes.toByteArray());
    }

    @Test public void importAndReplace() throws Exception {
        File dest = dir.newFolder("model");
        File file = new File(dest,"tokens.txt");
        Files.write(file.toPath(),"old".getBytes(java.nio.charset.StandardCharsets.UTF_8));
        LiteInstaller.install(data("tokens.txt", "abc"), dest, TEST, () -> false, n -> {});
        assertEquals("abc",new String(Files.readAllBytes(file.toPath()), java.nio.charset.StandardCharsets.UTF_8));
        assertFalse(new File(dest+".previous").exists());
    }
    @Test public void badPackageCannotReplaceOrEscape() throws Exception {
        File dest = dir.newFolder("model");
        File file = new File(dest,"tokens.txt");
        Files.write(file.toPath(),"old".getBytes(java.nio.charset.StandardCharsets.UTF_8));
        for (String bad : new String[]{"bad","empty","toolong","path","cancel"}) {
            try {
                var raw = data(bad.equals("path") ? "../escape" : "tokens.txt",
                    bad.equals("empty") ? "" : bad.equals("toolong") ? "123456" : bad.equals("bad") ? "def" : "abc");
                LiteInstaller.install(raw, dest, TEST, () -> "cancel".equals(bad), n -> {});
                fail(bad);
            } catch (IOException expected) { /* expected */ }
            assertEquals("old",new String(Files.readAllBytes(file.toPath()), java.nio.charset.StandardCharsets.UTF_8));
            assertFalse(new File(dir.getRoot(),"escape").exists());
            assertFalse(new File(dest+".incoming").exists());
        }
    }
    @Test public void releaseDigestMatchesDesktop() throws Exception {
        String archive = System.getenv("MORAI_LITE_ARCHIVE");
        org.junit.Assume.assumeTrue(archive != null);
        File dest = new File(dir.getRoot(), "release");
        LiteInstaller.install(new FileInputStream(archive), dest, LiteSignature.FILES, () -> false, n -> {});
        for (var file : LiteSignature.FILES) assertEquals(file.bytes(), new File(dest, file.name()).length());
    }
}
