package com.huivos.morai;

import static org.junit.Assert.*;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.security.*;
import java.util.*;
import java.util.zip.*;
import org.junit.Test;
import org.junit.Rule;
import org.junit.rules.TemporaryFolder;

public class PageBundleTest {
    @Rule public TemporaryFolder tmp = new TemporaryFolder();
    static final String V="0.1.50-20261231";
    static byte[] archive(String extra,String version) throws Exception {
        ByteArrayOutputStream bytes=new ByteArrayOutputStream();
        try(ZipOutputStream zip=new ZipOutputStream(bytes)) {
            for(String name:PageBundle.REQUIRED) {
                zip.putNextEntry(new ZipEntry(name));
                zip.write((name.equals("page-version.txt") ? version : "test").getBytes(StandardCharsets.UTF_8));
                zip.closeEntry();
            }
            if(extra!=null) {
                zip.putNextEntry(new ZipEntry(extra)); zip.write(1); zip.closeEntry();
            }
        }
        return bytes.toByteArray();
    }
    static PageBundle sign(byte[] data,PrivateKey key) throws Exception {
        String hash=PageBundle.hex(MessageDigest.getInstance("SHA-256").digest(data));
        Signature s=Signature.getInstance("SHA256withECDSA");
        s.initSign(key);
        s.update(("MORAI-PAGES-1\n1\n"+V+"\n"+data.length+"\n"+hash).getBytes(StandardCharsets.UTF_8));
        return new PageBundle(1,V,data.length,hash,Base64.getEncoder().encodeToString(s.sign()));
    }
    static KeyPair keys() throws Exception {
        KeyPairGenerator g=KeyPairGenerator.getInstance("EC");g.initialize(256);return g.generateKeyPair();
    }
    @Test public void signatureCoversVersionSizeAndContents() throws Exception {
        KeyPair key=keys();
        byte[] zip=archive("vendor/test.js",V);
        PageBundle b=sign(zip,key.getPrivate());
        b.authenticate(key.getPublic());
        assertThrows(GeneralSecurityException.class,()->b.authenticate(PageBundle.key()));
        assertThrows(GeneralSecurityException.class,()->new PageBundle(1,"0.1.60-20261231",b.size(),b.sha256(),b.signature()).authenticate(key.getPublic()));
        File root=new File(tmp.getRoot(),"pages");
        b.extract(zip,root);
        assertTrue(new File(root,"direct.html").isFile());
        assertTrue(new File(root,"vendor/test.js").isFile());
        zip[0]^=1;
        assertThrows(GeneralSecurityException.class,()->b.extract(zip,new File(tmp.getRoot(),"bad")));
        assertThrows(GeneralSecurityException.class,()->new PageBundle(2,V,b.size(),b.sha256(),b.signature()).extract(zip,root));
    }

    @Test public void noTraversalOrPartialPackage() throws Exception {
        PrivateKey key=keys().getPrivate();
        for(String path:List.of("../out.js","nested/../../out.js","/outside.js","x\\file.js","a.dex","lib/x.so","bad.json/../evil.js")) {
            byte[] zip=archive(path,V);
            assertThrows(IOException.class,()->sign(zip,key).extract(zip,new File(tmp.newFolder(),"stage")));
        }
        byte[] wrong=archive(null,"0.1.49-20261231");
        assertThrows(IOException.class,()->sign(wrong,key).extract(wrong,new File(tmp.newFolder(),"stage")));
        byte[] incomplete=new byte[]{1,2,3};
        assertThrows(IOException.class,()->sign(incomplete,key).extract(incomplete,new File(tmp.newFolder(),"stage")));
        assertThrows(IOException.class,()->PageBundle.read(new ByteArrayInputStream(wrong),16));
        assertTrue(PageBundle.order(V)>PageBundle.order("0.1.9-20261231"));
        assertTrue(PageBundle.order("0.2.1-20270101")>PageBundle.order(V));
        assertEquals(-1,PageBundle.order("../dir"));
    }
}
