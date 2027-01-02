package com.huivos.morai;

import java.io.*;
import java.nio.file.Files;
import java.util.HashSet;
import java.util.function.BooleanSupplier;
import org.apache.commons.compress.archivers.tar.TarArchiveInputStream;
import org.apache.commons.compress.compressors.bzip2.BZip2CompressorInputStream;

// Extract only fixed basenames from a verified, version-pinned model release.
// No archive name, directory, symlink or permission becomes an output path.
final class SpeechPackArchive {
    static final String[] FILES = {"encoder.int8.onnx", "decoder.onnx", "joiner.int8.onnx", "bpe.model", "tokens.txt"};
    static void clear(File dir) throws IOException {
        for (String name : FILES) Files.deleteIfExists(new File(dir, name).toPath());
        Files.deleteIfExists(dir.toPath());
    }
    static boolean ready(File dir) {
        for (String name : FILES) if (new File(dir, name).length() <= 0) return false;
        return true;
    }
    static void install(File archive, File dest, BooleanSupplier cancelled) throws IOException {
        File staging = new File(dest.getPath() + ".part");
        clear(staging);
        if (!staging.mkdirs()) throw new IOException("无法创建模型目录。");
        try {
            try (var tar = new TarArchiveInputStream(new BZip2CompressorInputStream(
                    new BufferedInputStream(new FileInputStream(archive), 65536)))) {
                byte[] bytes = new byte[65536];
                long remaining = 192L << 20;
                var seen = new HashSet<String>();
                for (var entry = tar.getNextTarEntry(); entry != null; entry = tar.getNextTarEntry()) {
                    if (cancelled.getAsBoolean()) throw new InterruptedIOException();
                    if (!entry.isFile() || entry.isLink() || entry.isSymbolicLink()) continue;
                    String path = entry.getName();
                    for (String name : FILES) {
                        if (!path.equals(name) && !path.endsWith("/" + name)) continue;
                        if (!seen.add(name) || entry.getSize() <= 0 || (remaining -= entry.getSize()) < 0)
                            throw new IOException("语音模型包内容无效。");
                        try (var out = new FileOutputStream(new File(staging, name))) {
                            for (int n; (n = tar.read(bytes)) != -1;) {
                                if (cancelled.getAsBoolean()) throw new InterruptedIOException();
                                out.write(bytes, 0, n);
                            }
                        }
                    }
                }
            }
            if (!ready(staging) || cancelled.getAsBoolean()) throw new IOException("语音模型未解压完成。");
            clear(dest);
            Files.move(staging.toPath(), dest.toPath());
        } finally { clear(staging); }
    }
}
