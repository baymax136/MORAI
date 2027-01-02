package com.huivos.morai;

import static org.junit.Assert.*;
import java.io.*;
import java.nio.file.Files;
import java.util.Arrays;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class SpeechEngineTest {
    @Rule public TemporaryFolder temp = new TemporaryFolder();

    private byte[] range(SpeechEngine.Library library) throws IOException {
        try (RandomAccessFile archive = new RandomAccessFile(System.getProperty("morai.sherpaAar"), "r")) {
            assertEquals(SpeechArchive.SIZE, archive.length());
            archive.seek(library.offset());
            byte[] bytes = new byte[library.packed()];
            archive.readFully(bytes);
            return bytes;
        }
    }
    private InputStream source(SpeechEngine.Library library) throws IOException {
        return new ByteArrayInputStream(range(library));
    }
    private File engineDir(SpeechEngine engine) {
        return new File(temp.getRoot(), "engine-" + SpeechArchive.VERSION + "/" + engine.abi());
    }
    @Test public void downloadsOnlyThisAbiAndReusesValidFiles() throws IOException {
        File model = temp.newFile("model.onnx");
        for (String abi : new String[] {"arm64-v8a", "armeabi-v7a", "x86", "x86_64"}) {
            SpeechEngine engine = new SpeechEngine(temp.getRoot(), "unknown", abi, "arm64-v8a");
            assertEquals(abi, engine.abi());
            assertFalse(engine.ready());
            AtomicLong received = new AtomicLong();
            engine.install(library -> {
                assertEquals(abi, library.abi());
                return source(library);
            }, () -> false, n -> {
                assertTrue(n >= received.getAndSet(n) && n <= engine.bytes());
            });
            assertTrue(engine.ready());
            assertEquals(engine.bytes(), received.get());
            assertEquals(abi.equals("x86") ? 2 : 1, engineDir(engine).list().length);
            engine.install(library -> { throw new AssertionError(); }, () -> false, n -> {});
            // Windows prevents unlinking read-only files. Android permits it.
            if (File.separatorChar == '\\')
                for (File file : engineDir(engine).listFiles()) assertTrue(file.setWritable(true));
            engine.delete();
            assertFalse(engine.ready());
            assertTrue(model.isFile());
        }
    }
    @Test public void interruptedOrTruncatedDownloadDoesNotInstall() throws IOException {
        SpeechEngine engine = new SpeechEngine(temp.getRoot(), "arm64-v8a");
        AtomicBoolean cancelled = new AtomicBoolean();
        assertThrows(InterruptedIOException.class, () ->
            engine.install(this::source, cancelled::get, n -> cancelled.set(true)));
        assertFalse(engine.ready());
        assertEquals(0, engineDir(engine).list().length);
        assertThrows(IOException.class, () -> engine.install(
            library -> new ByteArrayInputStream(Arrays.copyOf(range(library), 500)), () -> false, n -> {}));
        assertFalse(engine.ready());
        assertEquals(0, engineDir(engine).list().length);
    }
    @Test public void failedSecondDownloadLeavesNoPartialRuntime() {
        SpeechEngine engine = new SpeechEngine(temp.getRoot(), "x86");
        assertThrows(IOException.class, () -> engine.install(library -> {
            if (library.name().equals("libsherpa-onnx-jni.so")) throw new IOException("stopped");
            return source(library);
        }, () -> false, n -> {}));
        assertFalse(engine.ready());
        assertEquals(0, engineDir(engine).list().length);
    }
    @Test public void refusesTamperedLibraryBeforeNativeLoad() throws IOException {
        SpeechEngine engine = new SpeechEngine(temp.getRoot(), "arm64-v8a");
        engine.install(this::source, () -> false, n -> {});
        File lib = engineDir(engine).listFiles()[0];
        assertTrue(lib.setWritable(true));
        try (RandomAccessFile file = new RandomAccessFile(lib, "rw")) { file.writeByte(0); }
        assertTrue(engine.ready());
        assertThrows(IOException.class, engine::load);
        assertFalse(Files.exists(lib.toPath()));
        assertThrows(UnsatisfiedLinkError.class, () -> SpeechEngine.requireLoaded("sherpa-onnx-jni"));
    }
    @Test public void unsupportedAbiNeverDownloads() {
        SpeechEngine engine = new SpeechEngine(temp.getRoot(), "unknown");
        assertFalse(engine.ready());
        assertThrows(IOException.class, () -> engine.install(
            library -> { throw new AssertionError(); }, () -> false, n -> {}));
    }
}
