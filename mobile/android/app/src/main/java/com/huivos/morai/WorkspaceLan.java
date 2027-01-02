package com.huivos.morai;

import java.io.IOException;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.util.concurrent.TimeUnit;
import javax.net.ssl.*;

/** One authenticated LAN route per project. No system-wide TLS changes. */
final class WorkspaceLan {
    private final InetSocketAddress target;
    private final byte[] token;
    private final SSLSocketFactory factory;
    private volatile long retryAt = System.nanoTime();

    WorkspaceLan(InetAddress phone, int prefix, String host, int port, String pin, String secret)
            throws GeneralSecurityException, IOException {
        if (!(phone instanceof Inet4Address) || !phone.isSiteLocalAddress() || prefix < 8 || prefix > 30 ||
            !host.matches("[0-9]{1,3}(\\.[0-9]{1,3}){3}") || port < 1024 || port > 65535 ||
            !secret.matches("[A-Za-z0-9_-]{32}") || !pin.matches("[A-F0-9]{64}")) {
            throw new IOException("Invalid LAN route");
        }
        InetAddress address = InetAddress.getByName(host);
        if (!address.isSiteLocalAddress() || phone.equals(address) ||
                !sameSubnet(phone.getAddress(), address.getAddress(), prefix)) {
            throw new IOException("Not on the phone's LAN");
        }
        target = new InetSocketAddress(address, port);
        token = secret.getBytes(StandardCharsets.US_ASCII);
        byte[] fingerprint = new byte[32];
        for (int i = 0; i < fingerprint.length; i++) {
            fingerprint[i] = (byte) Integer.parseInt(pin.substring(2 * i, 2 * i + 2), 16);
        }
        var context = SSLContext.getInstance("TLS");
        context.init(null, new TrustManager[]{new X509TrustManager() {
            public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
            public void checkClientTrusted(X509Certificate[] chain, String type) throws CertificateException {
                throw new CertificateException();
            }
            public void checkServerTrusted(X509Certificate[] chain, String type) throws CertificateException {
                try {
                    if (chain != null && chain.length == 1 && MessageDigest.isEqual(fingerprint,
                            MessageDigest.getInstance("SHA-256").digest(chain[0].getEncoded()))) return;
                } catch (GeneralSecurityException error) { throw new CertificateException(error); }
                throw new CertificateException("Wrong project certificate");
            }
        }}, null);
        factory = context.getSocketFactory();
    }

    private static boolean sameSubnet(byte[] a, byte[] b, int prefix) {
        for (int i = 0; prefix > 0; i++, prefix -= 8) {
            if (((a[i] ^ b[i]) & (0xff << Math.max(0, 8 - prefix))) != 0) return false;
        }
        return true;
    }

    // Never read from the WebView before authentication succeeds. A failed
    // probe can fall back without losing bytes or replaying an HTTP operation.
    Socket connect(Socket raw) {
        if (System.nanoTime() - retryAt < 0) return null;
        try {
            raw.setTcpNoDelay(true);
            raw.connect(target, 350);
            var socket = (SSLSocket) factory.createSocket(raw, target.getHostString(), target.getPort(), true);
            socket.setSoTimeout(900);
            socket.startHandshake();
            socket.getOutputStream().write(token);
            if (socket.getInputStream().read() != 1) throw new IOException("LAN route rejected");
            socket.setSoTimeout(0);
            return socket;
        } catch (IOException | RuntimeException error) {
            retryAt = System.nanoTime() + TimeUnit.SECONDS.toNanos(20);
            return null;
        }
    }
}
