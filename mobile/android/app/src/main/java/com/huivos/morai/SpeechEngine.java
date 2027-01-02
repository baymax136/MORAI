package com.huivos.morai;

import java.io.*;
import java.math.BigInteger;
import java.net.URL;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.function.BooleanSupplier;
import java.util.function.LongConsumer;
import java.util.zip.Inflater;
import java.util.zip.InflaterInputStream;
import javax.net.ssl.HttpsURLConnection;

// Only the APK's build-time index can select code, file names and download ranges.
public final class SpeechEngine {
    record Library(String abi, String name, int offset, int packed, int bytes, String sha) {
        String range() { return offset + "-" + (offset + packed - 1); }
    }
    interface Source { InputStream open(Library library) throws IOException; }

    private static volatile boolean loaded;
    private volatile HttpsURLConnection connection;
    private final File directory;
    private final List<Library> libraries = new ArrayList<>();

    SpeechEngine(File root, String... abis) {
        for (String abi : abis) {
            for (Library library : SpeechArchive.LIBRARIES)
                if (library.abi.equals(abi)) libraries.add(library);
            if (!libraries.isEmpty()) break;
        }
        directory = new File(root, "engine-" + SpeechArchive.VERSION + "/" + abi());
    }

    String abi() { return libraries.isEmpty() ? "" : libraries.get(0).abi; }
    long bytes() {
        long total = 0;
        for (Library library : libraries) total += library.packed;
        return total;
    }
    private File file(Library library) { return new File(directory, library.name); }
    boolean ready() {
        for (Library library : libraries) if (file(library).length() != library.bytes) return false;
        return !libraries.isEmpty();
    }
    void delete() throws IOException {
        for (Library library : libraries) {
            Files.deleteIfExists(file(library).toPath());
            Files.deleteIfExists(new File(directory, library.name + ".part").toPath());
        }
    }

    private static MessageDigest digest() {
        try { return MessageDigest.getInstance("SHA-256"); }
        catch (NoSuchAlgorithmException e) { throw new AssertionError(e); }
    }
    private boolean verified(Library library, File path) throws IOException {
        if (path.length() != library.bytes) return false;
        MessageDigest hash = digest();
        try (InputStream input = new FileInputStream(path)) {
            byte[] block = new byte[65536];
            for (int n; (n = input.read(block)) != -1;) hash.update(block, 0, n);
        }
        return library.sha.equals(String.format(Locale.ROOT, "%064x", new BigInteger(1, hash.digest())));
    }

    // Called by the Sherpa class initializers instead of searching the APK by name.
    public static void requireLoaded(String name) {
        if (!loaded || !"sherpa-onnx-jni".equals(name)) throw new UnsatisfiedLinkError("语音引擎未加载。");
    }
    void load() throws IOException {
        synchronized (SpeechEngine.class) {
            if (!ready()) throw new IOException("请在「安卓语音输入」下载离线语音引擎。");
            if (loaded) return;
            for (Library library : libraries) {
                if (!verified(library, file(library))) {
                    Files.deleteIfExists(file(library).toPath());
                    throw new IOException("离线语音引擎校验失败，请重新下载。");
                }
            }
            try {
                // x86 has a separate libonnxruntime.so, ordered before the JNI library.
                for (Library library : libraries) System.load(file(library).getAbsolutePath());
                loaded = true;
            } catch (LinkageError | SecurityException error) {
                throw new IOException("本机无法加载离线语音引擎，请尝试系统听写或配对电脑识别。", error);
            }
        }
    }

    void cancel() {
        HttpsURLConnection http = connection;
        if (http != null) http.disconnect();
    }
    private InputStream download(Library library, BooleanSupplier cancelled) throws IOException {
        URL url = new URL(SpeechArchive.URL);
        for (int hop = 0; hop < 5; hop++) {
            String host = url.getHost();
            if (!"https".equals(url.getProtocol()) || !("github.com".equals(host) ||
                "release-assets.githubusercontent.com".equals(host) || "objects.githubusercontent.com".equals(host))) break;
            HttpsURLConnection http = (HttpsURLConnection) url.openConnection();
            connection = http;
            if (cancelled.getAsBoolean()) throw new InterruptedIOException();
            http.setInstanceFollowRedirects(false);
            http.setConnectTimeout(12000);
            http.setReadTimeout(25000);
            http.setRequestProperty("Accept-Encoding", "identity");
            http.setRequestProperty("Range", "bytes=" + library.range());
            int status = http.getResponseCode();
            if (status == 206 && ("bytes " + library.range() + "/" + SpeechArchive.SIZE)
                    .equals(http.getHeaderField("Content-Range"))) return http.getInputStream();
            String location = http.getHeaderField("Location");
            if (status < 300 || status >= 400 || location == null) break;
            url = new URL(url, location);
            http.disconnect();
        }
        throw new IOException("无法分段下载语音引擎。");
    }

    void install(BooleanSupplier cancelled, LongConsumer progress) throws IOException {
        try {
            install(library -> download(library, cancelled), cancelled, progress);
        } catch (IOException e) {
            throw new IOException("引擎下载或校验失败，请检查存储空间和 GitHub 网络连接后重试。", e);
        } finally {
            cancel();
            connection = null;
        }
    }

    void install(Source source, BooleanSupplier cancelled, LongConsumer progress) throws IOException {
        if (libraries.isEmpty()) throw new IOException("本机暂不支持离线语音引擎。");
        if (!directory.isDirectory() && !directory.mkdirs()) throw new IOException("无法创建语音目录。");
        List<File> added = new ArrayList<>();
        long received = 0;
        try {
            for (Library library : libraries) {
                if (cancelled.getAsBoolean()) throw new InterruptedIOException();
                if (!verified(library, file(library))) {
                    extract(library, source, cancelled, progress, received);
                    added.add(file(library));
                }
                received += library.packed;
                progress.accept(received);
            }
        } catch (IOException | RuntimeException failure) {
            // On x86 a cancelled second download must not strand the first library.
            for (File path : added) path.delete();
            throw failure;
        }
    }

    private void extract(Library library, Source source, BooleanSupplier cancelled, LongConsumer progress, long received)
            throws IOException {
        if (directory.getUsableSpace() < library.bytes + 32L * 1024 * 1024) throw new IOException("手机可用空间不足。");
        File part = new File(directory, library.name + ".part");
        Files.deleteIfExists(part.toPath());
        Inflater inflater = new Inflater(true);
        try {
            try (InputStream input = source.open(library);
                 InputStream stream = new InflaterInputStream(input, inflater, 65536);
                 FileOutputStream sink = new FileOutputStream(part)) {
                if (!part.setReadOnly()) throw new IOException("无法保护语音引擎文件。");
                byte[] block = new byte[65536];
                int written = 0;
                for (int n; (n = stream.read(block)) != -1;) {
                    if (cancelled.getAsBoolean()) throw new InterruptedIOException();
                    written += n;
                    if (written > library.bytes || inflater.getBytesRead() > library.packed)
                        throw new IOException("引擎大小不符。");
                    sink.write(block, 0, n);
                    progress.accept(received + inflater.getBytesRead());
                }
                if (!inflater.finished() || inflater.getBytesRead() != library.packed || written != library.bytes)
                    throw new IOException("引擎解压失败。");
            }
            if (!verified(library, part)) throw new IOException("引擎校验失败。");
            if (cancelled.getAsBoolean()) throw new InterruptedIOException();
            Files.move(part.toPath(), file(library).toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
        } finally {
            inflater.end();
            part.delete();
        }
    }
}
