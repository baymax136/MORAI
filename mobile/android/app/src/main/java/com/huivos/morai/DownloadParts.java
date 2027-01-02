package com.huivos.morai;

import java.io.*;
import java.util.HashSet;
import java.util.function.BooleanSupplier;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

// Staging is private. Document providers may be non-seekable (e.g. a cloud drive).
// Only the actual length of a verified prefix is a checkpoint, never UI progress.
final class DownloadParts {
    static final class Part implements Closeable {
        private final File partial, ready, meta;
        private FileOutputStream out;
        long length = -1, offset;
        String tag = "";

        Part(File dir, int index) throws IOException {
            partial = new File(dir, index + ".part");
            ready = new File(dir, index + ".ready");
            meta = new File(dir, index + ".version");
            if (ready.isFile()) {
                length = offset = ready.length();
                return;
            }
            if (!partial.isFile()) return;
            try (var in = new DataInputStream(new FileInputStream(meta))) {
                long size = in.readLong();
                String version = in.readUTF();
                if (size >= partial.length() && strong(version)) {
                    length = size;
                    tag = version;
                    offset = partial.length();
                    if (offset == length && offset > 0) finish();
                    return;
                }
            } catch (IOException ignored) { /* invalid or interrupted version record */ }
            if (!partial.delete()) throw new IOException("无法重置未完成的文件。");
        }

        private static boolean strong(String value) {
            return value.length() >= 2 && value.startsWith("\"") && value.endsWith("\"");
        }

        boolean complete() { return ready.isFile(); }

        void begin(long start, long size, String version) throws IOException {
            if (complete() || out != null || size < -1 || start != offset || (offset > 0 &&
                (!tag.equals(version) || size != length || partial.length() != offset))) {
                throw new IOException("文件版本或续传位置不匹配。");
            }
            if (start == 0) {
                length = size;
                tag = strong(version) ? version : "";
                try (var info = new DataOutputStream(new FileOutputStream(meta))) {
                    info.writeLong(length);
                    info.writeUTF(tag);
                }
            }
            out = new FileOutputStream(partial, start > 0);
        }

        void write(byte[] bytes) throws IOException {
            if (out == null || (length >= 0 && bytes.length > length - offset)) throw new IOException("下载范围有误。");
            out.write(bytes);
            offset += bytes.length;
        }

        @Override public void close() throws IOException {
            if (out != null) {
                var stream = out;
                out = null;
                stream.close();
            }
        }

        void finish() throws IOException {
            close();
            if ((length >= 0 && length != offset) || partial.length() != offset || !partial.renameTo(ready)) {
                throw new IOException("文件传输不完整。");
            }
            length = offset;
            meta.delete();
        }
    }

    static void publish(Part[] parts, String[] paths, OutputStream dest, BooleanSupplier cancelled) throws IOException {
        for (var part : parts) if (!part.complete()) throw new IOException("文件尚未下载完成。");
        byte[] buffer = new byte[128 * 1024];
        if (paths == null) {
            copy(parts[0], dest, buffer, cancelled);
            return;
        }
        try (var zip = new ZipOutputStream(new BufferedOutputStream(dest))) {
            zip.setLevel(0);
            var names = new HashSet<String>();
            for (int i = 0; i < paths.length; i++) {
                String path = paths[i];
                for (String piece : path.split("/", -1)) {
                    if (piece.isEmpty() || piece.equals(".") || piece.equals("..") || piece.matches(".*[:\\\\\\p{Cntrl}].*"))
                        throw new IOException("压缩包路径无效。");
                }
                if (!names.add(path)) throw new IOException("压缩包内有同名文件。");
                zip.putNextEntry(new ZipEntry(path));
                copy(parts[i], zip, buffer, cancelled);
                zip.closeEntry();
            }
        }
    }

    private static void copy(Part part, OutputStream out, byte[] bytes, BooleanSupplier cancelled) throws IOException {
        try (var in = new FileInputStream(part.ready)) {
            long copied = 0;
            for (int n; (n = in.read(bytes)) != -1;) {
                if (cancelled.getAsBoolean()) throw new InterruptedIOException();
                out.write(bytes, 0, n);
                copied += n;
            }
            if (copied != part.length) throw new IOException("暂存文件不完整。");
        }
    }

    static void clear(File dir) {
        File[] files = dir.listFiles();
        if (files != null) for (File file : files) file.delete();
        dir.delete();
    }
}
