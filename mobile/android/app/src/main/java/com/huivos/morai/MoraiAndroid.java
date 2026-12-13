package com.huivos.morai;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import android.webkit.CookieManager;
import com.getcapacitor.JSObject;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.Locale;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import org.json.JSONObject;

final class MoraiAndroid {
    private static final String IDENTITY_KEY = "morai.relay.identity";

    private MoraiAndroid() {}

    static Uri directUri(String value) {
        try {
            URI url = new URI(value);
            String host = url.getHost();
            if (host == null || url.getUserInfo() != null || url.getPort() > 65535 || host.equalsIgnoreCase("morai.localhost")) return null;
            String scheme = url.getScheme();
            if ("https".equals(scheme)) return Uri.parse(url.toASCIIString());
            if (!"http".equals(scheme) || !host.matches("(?:[0-9]{1,3}\\.){3}[0-9]{1,3}|\\[[0-9a-fA-F:]+\\]")) return null;
            InetAddress address = InetAddress.getByName(host);
            byte[] raw = address.getAddress();
            if (address.isSiteLocalAddress() || address.isLinkLocalAddress() || address.isLoopbackAddress() ||
                (raw.length == 16 && (raw[0] & 0xfe) == 0xfc)) return Uri.parse(url.toASCIIString());
        } catch (Exception ignored) { }
        return null;
    }

    static String origin(Uri value) {
        String scheme = value.getScheme();
        int port = value.getPort();
        String host = value.getHost();
        if (host.indexOf(':') >= 0 && !host.startsWith("[")) host = "[" + host + "]";
        if (port < 0 || port == (scheme.equals("https") ? 443 : 80)) port = -1;
        return (scheme + "://" + host + (port < 0 ? "" : ":" + port)).toLowerCase(Locale.ROOT);
    }

    static JSObject request(String origin, String path, String method, String body) throws Exception {
        HttpURLConnection connection = (HttpURLConnection) new URI(origin + path).toURL().openConnection();
        try {
            connection.setInstanceFollowRedirects(false);
            boolean probe = "/health".equals(path);
            connection.setUseCaches(false);
            connection.setConnectTimeout(probe ? 2000 : 4000);
            connection.setReadTimeout(probe ? 2000 : 6000);
            connection.setRequestMethod(method);
            connection.setRequestProperty("Accept", "application/json");
            CookieManager cookies = CookieManager.getInstance();
            String cookie = probe ? null : cookies.getCookie(origin + path);
            if (cookie != null) connection.setRequestProperty("Cookie", cookie);
            if (body != null) {
                connection.setDoOutput(true);
                connection.setRequestProperty("Origin", origin);
                connection.setRequestProperty("Content-Type", "application/json");
                try (java.io.OutputStream output = connection.getOutputStream()) {
                    output.write(body.getBytes(StandardCharsets.UTF_8));
                }
            }
            int status = connection.getResponseCode();
            for (var header : connection.getHeaderFields().entrySet()) {
                if (!probe && "set-cookie".equalsIgnoreCase(header.getKey())) {
                    for (String entry : header.getValue()) cookies.setCookie(origin + path, entry);
                    cookies.flush();
                }
            }
            InputStream input = status >= 400 ? connection.getErrorStream() : connection.getInputStream();
            JSONObject data = new JSONObject();
            if (input != null) try (InputStream stream = input; ByteArrayOutputStream bytes = new ByteArrayOutputStream()) {
                byte[] buffer = new byte[8192];
                int size;
                while ((size = stream.read(buffer)) != -1 && bytes.size() + size < 1024 * 1024) bytes.write(buffer, 0, size);
                try { data = new JSONObject(bytes.toString("UTF-8")); } catch (Exception ignored) { }
            }
            return new JSObject().put("status", status).put("data", data);
        } finally { connection.disconnect(); }
    }

    private static SharedPreferences preferences(Context context) {
        return context.getSharedPreferences("morai-native", Context.MODE_PRIVATE);
    }

    private static SecretKey identityKey() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (store.containsAlias(IDENTITY_KEY)) return (SecretKey) store.getKey(IDENTITY_KEY, null);
        KeyGenerator keys = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        keys.init(new KeyGenParameterSpec.Builder(IDENTITY_KEY, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
        return keys.generateKey();
    }

    static synchronized JSONObject readIdentity(Context context) throws Exception {
        return readSecret(context, IDENTITY_KEY);
    }

    static synchronized JSONObject readSecret(Context context, String name) throws Exception {
        String value = preferences(context).getString(name, "");
        if (value.isEmpty()) return null;
        String[] data = value.split(":", 2);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, identityKey(), new GCMParameterSpec(128, Base64.decode(data[0], Base64.NO_WRAP)));
        return new JSONObject(new String(cipher.doFinal(Base64.decode(data[1], Base64.NO_WRAP)), StandardCharsets.UTF_8));
    }

    static synchronized void writeIdentity(Context context, JSONObject value) throws Exception {
        writeSecret(context, IDENTITY_KEY, value);
    }

    static synchronized void writeSecret(Context context, String name, JSONObject value) throws Exception {
        if (value == null || value.toString().length() > 4096) throw new IllegalArgumentException();
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, identityKey());
        String data = Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP) + ":" +
            Base64.encodeToString(cipher.doFinal(value.toString().getBytes(StandardCharsets.UTF_8)), Base64.NO_WRAP);
        if (!preferences(context).edit().putString(name, data).commit()) throw new IllegalStateException();
    }
}
