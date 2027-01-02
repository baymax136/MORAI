package com.huivos.morai;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Locale;
import java.util.function.IntConsumer;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

record AndroidRelease(String version, String path, boolean oss) {
    static final String SITE = "https://morai.huivos.com";
    static final String OSS = "https://oss.xwksj.com/morai";
    static final int MAX_BYTES = 256 * 1024 * 1024;
    private static final Pattern APK = Pattern.compile(
        "\\shref\\s*=\\s*[\"'](?:" + Pattern.quote(SITE) + "|(" + Pattern.quote(OSS) + "))?(/downloads/android/[a-zA-Z0-9._-]+/" +
        "MORAI-Android-(\\d{1,6}\\.\\d{1,6}\\.\\d{1,6})(?:-Debug)?\\.apk)[\"']");

    static AndroidRelease latest(String html) throws IOException {
        Matcher links = APK.matcher(html);
        AndroidRelease best = null;
        while (links.find()) {
            if (links.group(2).contains("/../") || links.group(2).contains("/./")) continue;
            AndroidRelease next = new AndroidRelease(links.group(3), links.group(2), links.group(1) != null);
            if (best == null || next.newerThan(best.version) || (next.oss && next.version.equals(best.version))) best = next;
        }
        if (best == null) throw new IOException("无法读取官网安卓版本。");
        return best;
    }

    boolean newerThan(String installed) {
        String[] a = version.split("\\.");
        String[] b = installed.split("\\.");
        for (int i = 0; i < 3; i++) {
            int delta = Integer.parseInt(a[i]) - Integer.parseInt(b[i]);
            if (delta != 0) return delta > 0;
        }
        return false;
    }

    String checksumPath() {
        return path.substring(0, path.lastIndexOf('/') + 1) + "SHA256SUMS.txt";
    }

    String checksum(String sums) throws IOException {
        String file = path.substring(path.lastIndexOf('/') + 1);
        Matcher row = Pattern.compile("(?m)^([a-fA-F0-9]{64})[ \\t]+\\*?" + Pattern.quote(file) + "[ \\t]*$").matcher(sums);
        if (!row.find()) throw new IOException("缺少对应版本的校验值。");
        return row.group(1);
    }

    static void copyVerified(InputStream in, OutputStream out, long length, String expected, IntConsumer progress)
            throws IOException, NoSuchAlgorithmException {
        if (length > MAX_BYTES) throw new IOException("安装包过大。");
        MessageDigest sha = MessageDigest.getInstance("SHA-256");
        byte[] buffer = new byte[64 * 1024];
        int count, total = 0, last = -1;
        while ((count = in.read(buffer)) != -1) {
            total += count;
            if (Thread.currentThread().isInterrupted() || total > MAX_BYTES) throw new IOException("下载已中断。");
            sha.update(buffer, 0, count);
            if (out != null) out.write(buffer, 0, count);
            int percent = length > 0 ? (int) (total * 100L / length) : -1;
            if (percent != last) progress.accept(percent);
            last = percent;
        }
        StringBuilder hex = new StringBuilder();
        for (byte value : sha.digest()) hex.append(String.format(Locale.ROOT, "%02x", value & 255));
        if (total == 0 || (length >= 0 && total != length) || !expected.equalsIgnoreCase(hex.toString())) {
            throw new IOException("安装包校验失败。");
        }
    }
}
