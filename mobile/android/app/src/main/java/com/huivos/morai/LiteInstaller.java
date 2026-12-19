package com.huivos.morai;

import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.StandardOpenOption;
import java.security.MessageDigest;
import java.util.HashMap;
import java.util.function.BooleanSupplier;
import java.util.function.LongConsumer;
import java.util.zip.ZipInputStream;

/** Import the locally selected release. Only paths from the built-in table reach the filesystem. */
final class LiteInstaller {
    record Entry(String name, long bytes, String sha) {}

    static void clear(File dir, Entry[] files) throws IOException {
        for (Entry f : files) Files.deleteIfExists(new File(dir, f.name).toPath());
        Files.deleteIfExists(dir.toPath());
    }

    private static String digest(byte[] bytes) {
        StringBuilder hex = new StringBuilder();
        for (byte value : bytes) hex.append(String.format(java.util.Locale.ROOT, "%02x", value & 255));
        return hex.toString();
    }

    static void install(InputStream raw, File dest, Entry[] files, BooleanSupplier cancelled,
                        LongConsumer receive) throws Exception {
        if (raw == null) throw new IOException("无法打开所选模型包。");
        File stage = new File(dest.getPath() + ".incoming");
        File backup = new File(dest.getPath() + ".previous");
        try (ZipInputStream zip = new ZipInputStream(raw)) {
            if (backup.exists() && !dest.exists()) Files.move(backup.toPath(), dest.toPath());
            clear(stage, files);
            clear(backup, files);
            Files.createDirectories(stage.toPath());
            var remaining = new HashMap<String,Entry>();
            for (Entry f : files) remaining.put(f.name, f);
            byte[] block = new byte[64 * 1024];
            for (var part = zip.getNextEntry(); part != null; part = zip.getNextEntry()) {
                Entry spec = remaining.remove(part.getName());
                if (part.isDirectory() || spec == null) throw new IOException("模型包包含未知或重复文件。");
                MessageDigest sha = MessageDigest.getInstance("SHA-256");
                long count = 0;
                try (var out = Files.newOutputStream(new File(stage, spec.name).toPath(), StandardOpenOption.CREATE_NEW)) {
                    for (int read; (read = zip.read(block)) >= 0;) {
                        if (cancelled.getAsBoolean()) throw new IOException("已取消导入。");
                        count += read;
                        if (count > spec.bytes) throw new IOException("模型文件超出预期长度。");
                        sha.update(block, 0, read);
                        out.write(block, 0, read);
                        receive.accept(read);
                    }
                }
                if (count != spec.bytes || !spec.sha.equals(digest(sha.digest())))
                    throw new IOException("MORAI Lite 模型包校验失败，请核对版本。");
            }
            if (!remaining.isEmpty() || cancelled.getAsBoolean()) throw new IOException("模型包不完整或已取消导入。");
            if (dest.exists()) Files.move(dest.toPath(), backup.toPath());
            try { Files.move(stage.toPath(), dest.toPath()); }
            catch (IOException error) {
                if (backup.exists()) Files.move(backup.toPath(), dest.toPath());
                throw error;
            }
            clear(backup, files);
        } finally { clear(stage, files); }
    }
}
