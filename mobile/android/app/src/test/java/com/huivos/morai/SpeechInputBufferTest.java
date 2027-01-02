package com.huivos.morai;

import static com.huivos.morai.SpeechWindow.*;
import static org.junit.Assert.*;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.*;
import org.junit.Test;

public class SpeechInputBufferTest {
    private final SpeechInputBuffer buffer = new SpeechInputBuffer();
    private final short[] mic = new short[FRAME];
    private final float[] block = new float[FRAME];
    private int sent, received;

    private void write(int count) {
        for (int i = 0; i < count; i++) mic[i] = (short) (sent++ * 71);
        assertTrue(buffer.offer(mic, count));
    }

    private void read(int count) throws Exception {
        assertEquals(count, buffer.read(block));
        for (int i = 0; i < count; i++) assertEquals((short) (received++ * 71) / 32768f, block[i], 0f);
    }

    @Test(timeout = 5000) public void slowStartupAndShortReadsKeepAllSamples() throws Exception {
        // Simulate a 12-second model load, with 4 ms microphone reads.
        for (int i = 0; i < 3000; i++) write(64);
        assertEquals(12000, buffer.pendingMs());
        write(137);
        buffer.finish();
        while (sent - received >= FRAME) read(FRAME);
        read(137);
        read(0);
        assertEquals(sent, received);
        assertEquals(12008, buffer.peakMs());
        assertEquals(0, buffer.pendingMs());
    }

    @Test(timeout = 5000) public void longRecordingWrapsWithoutGapsOrDuplicates() throws Exception {
        for (int i = 0; i < 6000; i++) {
            write(31);
            write(FRAME - 31);
            if (i > 99) read(FRAME);
        }
        buffer.finish();
        while (sent != received) read(FRAME);
        read(0);
        assertEquals(101 * 32, buffer.peakMs());
    }

    @Test(timeout = 5000) public void overflowNeverOverwritesOlderSpeech() throws Exception {
        while (sent < SpeechInputBuffer.CAPACITY) write(Math.min(FRAME, SpeechInputBuffer.CAPACITY - sent));
        assertEquals(30000, buffer.pendingMs());
        assertFalse(buffer.offer(mic, 1));
        buffer.finish();
        while (received < sent) read(Math.min(FRAME, sent - received));
        read(0);
    }

    @Test public void stopWakesWaitingReaderWithLastPartialFrame() throws Exception {
        ExecutorService worker = Executors.newSingleThreadExecutor();
        try {
            write(19);
            Future<Integer> pending = worker.submit(() -> buffer.read(block));
            buffer.finish();
            assertEquals(19, (int) pending.get(1, TimeUnit.SECONDS));
            assertEquals(0, buffer.read(block));
        } finally { worker.shutdownNow(); }
    }

    @Test(timeout = 5000) public void startupSharesOneLoadAndTrimCannotResurrectIt() throws Exception {
        ScheduledExecutorService loader = Executors.newSingleThreadScheduledExecutor();
        ExecutorService decoder = Executors.newSingleThreadExecutor();
        List<String> closed = new ArrayList<>();
        SpeechModelCache<String> cache = new SpeechModelCache<>(loader, closed::add);
        try {
            CountDownLatch loading = new CountDownLatch(1), release = new CountDownLatch(1);
            cache.warm("160", () -> { loading.countDown(); release.await(); return "one"; });
            loading.await();
            assertTrue(cache.shouldPrime("160"));
            assertFalse(cache.shouldPrime("480"));
            cache.background(true);
            assertFalse(cache.shouldPrime("160"));
            cache.background(false);
            cache.warm("160", () -> { throw new AssertionError("duplicate"); });
            Future<String> use = decoder.submit(() -> cache.take("160"));
            long limit=System.nanoTime()+TimeUnit.SECONDS.toNanos(2);
            while (cache.shouldPrime("160") && System.nanoTime()<limit) Thread.sleep(1);
            boolean skipPrime=!cache.shouldPrime("160");
            release.countDown();
            assertTrue(skipPrime);
            assertEquals("one", use.get());
            assertNull(cache.take("160"));
            CountDownLatch started = new CountDownLatch(1), complete = new CountDownLatch(1);
            cache.warm("480", () -> { started.countDown(); complete.await(); return "stale"; });
            started.await();
            cache.clear();
            complete.countDown();
            loader.submit(() -> {}).get();
            assertNull(cache.take("480"));
            assertEquals(List.of("stale"), closed);
            cache.warm("160", () -> { throw new java.io.IOException(); });
            assertNull(cache.take("160"));
            cache.background(true);
            cache.warm("160", () -> "background");
            assertNull(cache.take("160"));
            cache.background(false);
            cache.warm("160", () -> "ready");
            assertEquals("ready", cache.take("160"));
        } finally { cache.clear(); loader.shutdownNow(); decoder.shutdownNow(); }
    }

    @Test public void warmModelIsExclusivelyOwnedAndExpiresOnlyWhenIdle() throws Exception {
        class Clock extends ScheduledThreadPoolExecutor {
            Runnable expiry;
            int expectedSeconds = 300;
            Clock() { super(1); }
            @Override public ScheduledFuture<?> schedule(Runnable r, long delay, TimeUnit unit) {
                if (delay > 0) {
                    assertEquals(expectedSeconds, unit.toSeconds(delay));
                    expiry = r;
                }
                return super.schedule(r, delay, unit);
            }
            void flush() throws Exception { submit(() -> {}).get(1, TimeUnit.SECONDS); }
        }
        Clock clock = new Clock();
        try {
            List<String> closed = new ArrayList<>();
            SpeechModelCache<String> cache = new SpeechModelCache<>(clock, closed::add);
            cache.keep("480", "one");
            Runnable oldTimer = clock.expiry;
            assertEquals("one", cache.take("480"));
            assertNull(cache.take("480"));
            cache.keep("480", "one");
            oldTimer.run();
            assertEquals("one", cache.take("480"));
            cache.keep("480", "one");
            assertNull(cache.take("160"));
            cache.keep("160", "two");
            clock.expiry.run();
            assertNull(cache.take("160"));
            cache.keep("480", "three");
            clock.expectedSeconds = 45;
            cache.background(true);
            Runnable paused = clock.expiry;
            clock.expectedSeconds = 300;
            cache.background(false);
            paused.run();
            assertEquals("three", cache.take("480"));
            cache.keep("480", "three");
            cache.clear();
            cache.clear();
            clock.flush();
            assertEquals(List.of("one", "two", "three"), closed);
        } finally { clock.shutdownNow(); }
    }
}
