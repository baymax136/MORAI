package com.huivos.morai;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

import androidx.test.platform.app.InstrumentationRegistry;
import androidx.webkit.JavaScriptReplyProxy;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.After;
import org.junit.Test;

public final class WorkspaceDownloadViewTest {
    private static final String URL = "/api/threads/t/file?path=test&download=1";
    private final String id = UUID.randomUUID().toString();
    private final LinkedBlockingQueue<String> messages = new LinkedBlockingQueue<>();
    private WorkspaceDownloadView worker;

    // Use the actual detached WebView, origin filter, APK modules and bridge.
    // Calling transfer() directly in a browser would skip all four.
    private void start(String origin, JSONObject profile, JSONArray files) throws Exception {
        var instrumentation = InstrumentationRegistry.getInstrumentation();
        var request = new JSONObject().put("id", id).put("action", "start").put("profile", profile)
            .put("files", new JSONArray().put(new JSONObject().put("url", URL))).put("name", "test");
        var config = new JSONObject().put("files", files).toString();
        var receiver = new WorkspaceDownloadView.Receiver() {
            @Override public void message(String json, byte[] bytes, JavaScriptReplyProxy reply) {
                messages.add(json);
                reply.postMessage("{\"action\":\"ready\"}".equals(json) ? config : "{}");
            }
            @Override public void failed() { messages.add("{\"action\":\"failed\"}"); }
        };
        instrumentation.runOnMainSync(() -> {
            try {
                var job = WorkspaceDownload.prepare(instrumentation.getTargetContext(), origin, request);
                worker = new WorkspaceDownloadView(job, receiver);
                worker.start();
            } catch (Exception error) { messages.add(error.toString()); }
        });
        next("ready");
    }

    private JSONObject next(String expected) throws Exception {
        String json = messages.poll(12, TimeUnit.SECONDS);
        assertNotNull("No reply from the service WebView waiting for " + expected, json);
        var data = new JSONObject(json);
        assertEquals(json, expected, data.getString("action"));
        return data;
    }

    @After public void close() {
        InstrumentationRegistry.getInstrumentation().runOnMainSync(() -> {
            if (worker != null) worker.destroy();
            WorkspaceDownload.active.remove(id);
        });
    }

    @Test public void detachedWorkerBootsAndReceivesReply() throws Exception {
        var profile = new JSONObject().put("hostId", "fixture").put("hostPublicKey", "fixture");
        start(TaskNotificationBridge.APP_ORIGIN, profile, new JSONArray());
        next("finish");
    }

    @Test public void directResumeAppliesRangeExactlyOnce() throws Exception {
        try (var server = new ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"))) {
            server.setSoTimeout(5000);
            var file = new JSONObject().put("url", URL).put("offset", 3).put("length", 6).put("tag", "\"v1\"");
            start("http://127.0.0.1:" + server.getLocalPort(), null, new JSONArray().put(file));
            try (var socket = server.accept()) {
                socket.setSoTimeout(5000);
                var input = new BufferedReader(new InputStreamReader(socket.getInputStream(), StandardCharsets.US_ASCII));
                assertEquals("GET " + URL + " HTTP/1.1", input.readLine());
                boolean range = false, version = false;
                for (String line; (line = input.readLine()) != null && !line.isEmpty();) {
                    range |= line.equalsIgnoreCase("Range: bytes=3-5");
                    version |= line.equalsIgnoreCase("If-Match: \"v1\"");
                }
                assertTrue(range && version);
                socket.getOutputStream().write(("HTTP/1.1 206 Partial Content\r\nETag: \"v1\"\r\n" +
                    "Content-Range: bytes 3-5/6\r\nContent-Length: 3\r\nConnection: close\r\n\r\ndef")
                    .getBytes(StandardCharsets.US_ASCII));
            }
            assertEquals(6, next("begin").getInt("length"));
            assertEquals("ZGVm", next("write").getString("bytes"));
            next("end");
            next("finish");
        }
    }
}
