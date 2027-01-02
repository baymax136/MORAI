package com.huivos.morai;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyFactory;
import java.security.MessageDigest;
import java.security.PublicKey;
import java.security.Signature;
import java.security.spec.X509EncodedKeySpec;
import java.util.Base64;
import java.util.HashSet;
import java.util.Set;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

// The release key is separate from the APK certificate and never leaves the publisher.
record PageBundle(int bridge, String version, int size, String sha256, String signature) {
    static final String PUBLIC_KEY = "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEjb/mH1zbaPIYYcfEwDzkgiRsfRhP1+G5ynIitH6p6/gc5eRoJOE/vI2KAIczaI+813r9FlfutmAYM8n1FgXEcw==";
    static final int BRIDGE = 1;
    static final int MAX = 24 * 1024 * 1024;
    static final Set<String> REQUIRED = new HashSet<>(java.util.Arrays.asList("index.html", "direct.html", "app.js", "app.css", "android-start.js",
        "android-direct-voice.js", "android-direct-download.js", "android-tts.js", "android-pull-refresh.js", "page-version.txt"));

    static long order(String id) {
        if (id == null || !id.matches("[0-9]{1,5}\\.[0-9]{1,5}\\.[0-9]{1,5}-[0-9]{8}")) return -1;
        String[] n = id.split("[.-]");
        return Long.parseLong(n[0])*10000000000L + Long.parseLong(n[1])*100000L + Long.parseLong(n[2]);
    }

    static PublicKey key() throws GeneralSecurityException {
        return KeyFactory.getInstance("EC").generatePublic(new X509EncodedKeySpec(Base64.getDecoder().decode(PUBLIC_KEY)));
    }

    void authenticate(PublicKey key) throws GeneralSecurityException {
        if (order(version)<0 || bridge<1 || size<1 || size>MAX || !sha256.matches("[0-9a-f]{64}") ||
            signature.length()>128) throw new GeneralSecurityException("页面清单格式不正确");
        Signature check = Signature.getInstance("SHA256withECDSA");
        check.initVerify(key);
        check.update(("MORAI-PAGES-1\n"+bridge+"\n"+version+"\n"+size+"\n"+sha256).getBytes(StandardCharsets.UTF_8));
        if (!check.verify(Base64.getDecoder().decode(signature))) throw new GeneralSecurityException("页面签名不匹配");
    }

    static byte[] read(InputStream stream, int limit) throws IOException {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        byte[] buf = new byte[16384];
        for (int n; (n=stream.read(buf))!=-1;) {
            if (bytes.size()+n>limit) throw new IOException("页面资源过大");
            bytes.write(buf,0,n);
        }
        return bytes.toByteArray();
    }

    static boolean allowed(String name) {
        return name.length()<=220 && (name.equals("page-version.txt") ||
            name.matches("(?:[a-zA-Z0-9_@+-][a-zA-Z0-9_.@+-]*/)*[a-zA-Z0-9_@+-][a-zA-Z0-9_.@+-]*\\.(?:m?js|html|css|json|woff2|webmanifest|mp3|jpg|png|webp|svg|ico|wasm)"));
    }

    void extract(byte[] zip, File stage) throws IOException, GeneralSecurityException {
        if (bridge!=BRIDGE || zip.length!=size || !sha256.equals(hex(MessageDigest.getInstance("SHA-256").digest(zip)))) {
            throw new GeneralSecurityException("页面资源版本或校验值不符");
        }
        if (!stage.mkdir()) throw new IOException("页面暂存目录不可用");
        Set<String> files=new HashSet<>();
        int total=0;
        try (ZipInputStream in=new ZipInputStream(new ByteArrayInputStream(zip))) {
            byte[] buf=new byte[16384];
            for (ZipEntry e; (e=in.getNextEntry())!=null;) {
                String name=e.getName();
                if (!allowed(name) || !files.add(name) || files.size()>=1500) throw new IOException("页面文件名不合法");
                File file=new File(stage,name);
                File parent=file.getParentFile();
                if (!parent.isDirectory() && !parent.mkdirs()) throw new IOException("无法建立页面目录");
                try (FileOutputStream out=new FileOutputStream(file)) {
                    for (int n;(n=in.read(buf))!=-1;) {
                        total+=n;
                        if (total>64*1024*1024) throw new IOException("页面解压超限");
                        out.write(buf,0,n);
                    }
                }
            }
        }
        if (!files.containsAll(REQUIRED)) throw new IOException("缺少页面入口");
        try (InputStream in=new java.io.FileInputStream(new File(stage,"page-version.txt"))) {
            if (!version.equals(new String(read(in,64),StandardCharsets.UTF_8))) throw new IOException("页面版本不一致");
        }
    }

    static String hex(byte[] bytes) {
        StringBuilder out=new StringBuilder();
        for(byte b:bytes) out.append(Integer.toHexString((b&255)|256).substring(1));
        return out.toString();
    }
}
