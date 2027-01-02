package com.huivos.morai;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.RandomAccessFile;
import java.security.NoSuchAlgorithmException;

// Only one private partial download is retained. A retry of the same approved
// content can resume, even if the publisher has issued a different batch ID.
record GroupApk(String sha, int size, String version, int code) {
    static final int BLOCK = 384 * 1024;

    GroupApk {
        if (sha == null || !sha.matches("[0-9a-f]{64}") || size <= 0 || size > AndroidRelease.MAX_BYTES ||
            version == null || !version.matches("\\d{1,6}\\.\\d{1,6}\\.\\d{1,6}") || code <= 0) {
            throw new IllegalArgumentException("Android 安装包信息无效。");
        }
    }

    int resume(File file) throws IOException {
        long length = file.length();
        if (length == size) return size;
        int safe = length > size ? 0 : (int) (length / BLOCK) * BLOCK;
        if (length != safe) {
            try (RandomAccessFile out = new RandomAccessFile(file, "rw")) { out.setLength(safe); }
        }
        return safe;
    }

    int append(File file, int offset, byte[] block) throws IOException {
        if (offset < 0 || offset >= size || offset % BLOCK != 0 || offset != file.length() ||
                block.length != Math.min(BLOCK, size - offset)) throw new IOException("Android 下载进度已改变。");
        try (FileOutputStream stream = new FileOutputStream(file, true)) { stream.write(block); }
        return offset + block.length;
    }

    void verify(File file) throws IOException, NoSuchAlgorithmException {
        if (file.length() != size) throw new IOException("Android 下载不完整。");
        try (FileInputStream stream = new FileInputStream(file)) {
            AndroidRelease.copyVerified(stream, null, size, sha, percent -> {});
        }
    }

    boolean current(String installedVersion, long installedCode) {
        return installedCode > code || installedCode == code && version.equals(installedVersion);
    }
}
