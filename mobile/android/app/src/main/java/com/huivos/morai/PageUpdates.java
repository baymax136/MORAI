package com.huivos.morai;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import androidx.appcompat.app.AppCompatActivity;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.Executors;
import java.util.concurrent.ExecutorService;
import org.json.JSONObject;

/** A page set is pinned for the life of each WebView. Only a new main window
 * may adopt a pending set. An interrupted first launch rolls back on restart. */
final class PageUpdates {
    private static final String[] SITES={"https://morai.huivos.com","https://morai2.huivos.com"};
    private static final ExecutorService WORK=Executors.newSingleThreadExecutor();
    private static final Handler MAIN=new Handler(Looper.getMainLooper());
    private static final long INTERVAL=5*60_000L;
    private static PageUpdates instance;
    private final Context app;
    private final SharedPreferences prefs;
    private final File dir;
    private final String builtIn, apk;
    private volatile String active;
    private volatile boolean checking;
    private volatile String status="";
    private long nextCheck;
    private final List<String> inUse=new ArrayList<>();

    static synchronized PageUpdates get(Context context) {
        if (instance==null) instance=new PageUpdates(context.getApplicationContext());
        return instance;
    }

    private PageUpdates(Context context) {
        app=context;
        dir=new File(context.getNoBackupFilesDir(),"morai-pages-v1");
        prefs=context.getSharedPreferences("morai-pages-v1",0);
        String name="", bundled="";
        try (InputStream in=app.getAssets().open("public/page-version.txt")) {
            bundled=new String(PageBundle.read(in,64),StandardCharsets.UTF_8);
            name=app.getPackageManager().getPackageInfo(app.getPackageName(),0).versionName;
        } catch(Exception ignored) {}
        builtIn=bundled;
        apk=name;
        String trial=saved("trial");
        if (!trial.isEmpty()) rollback(trial);
        active=current();
        remember(active);
        WORK.execute(this::clean);
    }

    private String saved(String key) { return prefs.getString(key,""); }
    private void remember(String version) { if (!inUse.contains(version)) inUse.add(version); }
    private String current() {
        String version=saved("good");
        return usable(version) ? version : builtIn;
    }
    private boolean usable(String version) {
        if (PageBundle.order(version)<=PageBundle.order(builtIn) || PageBundle.order(version)<0) return false;
        File root=new File(dir,version);
        for(String path:PageBundle.REQUIRED) if (!new File(root,path).isFile()) return false;
        return true;
    }
    private synchronized void clean() {
        File[] items=dir.listFiles();
        if (items==null) return;
        for (File file:items) {
            String name=file.getName();
            if (!inUse.contains(name) && !name.equals(saved("pending")) &&
                (name.equals("stage") || PageBundle.order(name)>=0)) remove(file);
        }
    }
    private static void remove(File file) {
        File[] items=file.listFiles();
        if (items!=null) for (File item:items) remove(item);
        file.delete();
    }

    synchronized String openPage() {
        String pending=saved("pending");
        if (usable(pending) && PageBundle.order(pending)>PageBundle.order(active) && saved("trial").isEmpty()) {
            if (prefs.edit().putString("trial",pending).remove("pending").commit()) {
                active=pending;
                remember(active);
            }
        }
        return active;
    }
    File root(String version) { return version.equals(builtIn) ? null : new File(dir,version); }
    private synchronized void confirm(String version) {
        if (version.equals(saved("trial")) && version.equals(active)) {
            prefs.edit().putString("good",version).remove("trial").commit();
            status="";
        }
    }
    private synchronized void rollback(String version) {
        prefs.edit().putString("rejected",version).remove("trial").commit();
        active=current();
        status="新页面未能启动，已恢复上个可用版本";
    }

    // Runs on a dedicated worker. The server cannot provide URLs or arbitrary paths.
    private static byte[] fetch(String url,int limit) throws IOException {
        HttpURLConnection c=(HttpURLConnection)new URL(url).openConnection();
        try {
            c.setInstanceFollowRedirects(false);
            c.setUseCaches(false);
            c.setRequestProperty("Accept-Encoding","identity");
            c.setConnectTimeout(7000); c.setReadTimeout(20000);
            if (c.getResponseCode()!=200 || c.getContentLengthLong()>limit) throw new IOException("网页暂不可用");
            try(InputStream in=c.getInputStream()) { return PageBundle.read(in,limit); }
        } finally { c.disconnect(); }
    }

    private static PageBundle latest(String site) throws Exception {
        JSONObject m=new JSONObject(new String(fetch(site+"/android-pages.json?t="+System.currentTimeMillis(),4096),StandardCharsets.UTF_8));
        PageBundle meta=new PageBundle(m.getInt("bridge"),m.getString("version"),m.getInt("size"),
            m.getString("sha256"),m.getString("signature"));
        meta.authenticate(PageBundle.key());
        return meta;
    }

    private void download() throws Exception {
        PageBundle best=null;
        String source=null;
        for (String site:SITES) {
            try {
                PageBundle meta=latest(site);
                if (best==null || PageBundle.order(meta.version())>PageBundle.order(best.version())) {best=meta; source=site;}
            } catch(Exception ignored) {}
        }
        if (best==null) throw new IOException("无法验证页面版本");
        if (best.bridge()!=PageBundle.BRIDGE) {status="新版页面需要升级安卓应用";return;}
        long floor=Math.max(PageBundle.order(active),PageBundle.order(saved("rejected")));
        if (usable(saved("pending"))) floor=Math.max(floor,PageBundle.order(saved("pending")));
        if (PageBundle.order(best.version())<=floor) {
            status=best.version().equals(saved("rejected")) ? "已回退，等待后续版本" : "已核对官网版本";
            return;
        }
        String path="/android-pages-"+best.sha256()+".json";
        File stage=new File(dir,"stage");
        if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("页面目录不可用");
        for(String site:new String[]{source, source.equals(SITES[0]) ? SITES[1] : SITES[0]}) {
            try {
                remove(stage);
                int limit=((best.size()+2)/3)*4+2;
                byte[] body=fetch(site+path,limit);
                if(body.length!=limit || body[0]!='"' || body[limit-1]!='"') throw new IOException("页面包格式错误");
                byte[] zip=android.util.Base64.decode(body,1,limit-2,android.util.Base64.NO_WRAP);
                best.extract(zip,stage);
                synchronized(this) {
                    File target=new File(dir,best.version());
                    if(inUse.contains(best.version())) return;
                    remove(target);
                    if(!stage.renameTo(target) || !prefs.edit().putString("pending",best.version()).commit())
                        throw new IOException("无法保存页面");
                    status="已下载并验证";
                }
                return;
            } catch(Exception e) { remove(stage); }
        }
        throw new IOException("页面下载失败");
    }

    synchronized void check(boolean manual) {
        long now=android.os.SystemClock.elapsedRealtime();
        if (checking || (!manual && now<nextCheck)) return;
        checking=true;
        nextCheck=now+INTERVAL;
        WORK.execute(()->{
            try { download(); }
            catch (Exception error) { status="暂时无法同步，已保留当前页面"; }
            finally { checking=false; }
        });
    }

    private synchronized String available(String version) {
        // An activity behind the current WebView may still be showing the
        // preceding version after its sibling confirmed the signed update.
        if (!saved("trial").isEmpty()) return "";
        String pending=saved("pending");
        String next=usable(pending) && PageBundle.order(pending)>PageBundle.order(active) ? pending : active;
        return PageBundle.order(next)>PageBundle.order(version) ? next : "";
    }

    private JSONObject info(String version) throws Exception {
        return new JSONObject().put("apk",apk).put("version",version).put("checking",checking)
            .put("pending",available(version)).put("canApply",true)
            .put("status",status);
    }

    void attach(AppCompatActivity activity, WebView view, String origin, String version, boolean main) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return;
        WebViewCompat.addWebMessageListener(view,"moraiPages",Collections.singleton(origin),(page,message,from,top,reply)->{
            if (!top || !origin.equals(MoraiAndroid.origin(from)) || activity.isDestroyed()) return;
            String action=message.getData();
            try {
                if ("ready".equals(action)) confirm(version);
                if ("check".equals(action)) check(true);
                if ("periodic".equals(action)) check(false);
                if ("apply".equals(action) && !available(version).isEmpty() && activity.hasWindowFocus() && !activity.isFinishing()) {
                    activity.recreate();
                    return;
                }
                reply.postMessage(info(version).put("main",main).toString());
            } catch(Exception ignored) {}
        });
        if (version.equals(saved("trial"))) {
            MAIN.postDelayed(()->{
                if (!activity.isDestroyed() && !activity.isFinishing() && version.equals(saved("trial"))) {
                    rollback(version);
                    activity.recreate();
                }
            },30000);
        }
    }

    WebResourceResponse direct(Uri uri,String version,boolean mainFrame) {
        String path=uri.getPath();
        if (path==null || !path.startsWith("/") || path.startsWith("/api/")) return null;
        boolean entry=path.equals("/") || path.equals("/index.html") || path.equals("/settings");
        String name=entry ? "direct.html" : path.substring(1);
        if (!PageBundle.allowed(name)) return null;
        if (!entry && (mainFrame || name.equals("direct.html") || name.equals("android-start.js"))) return null;
        String mime=switch (name.substring(name.lastIndexOf('.')+1)) {
            case "mjs","js" -> "text/javascript";
            case "css" -> "text/css";
            case "html" -> "text/html";
            case "woff2" -> "font/woff2";
            case "webp" -> "image/webp";
            case "png" -> "image/png";
            case "jpg" -> "image/jpeg";
            case "svg" -> "image/svg+xml";
            case "mp3" -> "audio/mpeg";
            case "wasm" -> "application/wasm";
            case "webmanifest" -> "application/manifest+json";
            default -> "application/json";
        };
        try {
            File root=root(version);
            InputStream stream=root==null ? app.getAssets().open("public/"+name) : new FileInputStream(new File(root,name));
            return new WebResourceResponse(mime,mime.startsWith("text/")?"UTF-8":null,200,"OK",
                Collections.singletonMap("Cache-Control","no-store"),stream);
        } catch(IOException e) {
            // The desktop still serves dynamic resources such as pet models.
            if(name.contains("/") && !name.startsWith("vendor/")) return null;
            return new WebResourceResponse("text/plain","UTF-8",404,"Not Found",null,new java.io.ByteArrayInputStream(new byte[0]));
        }
    }
}
