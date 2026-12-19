package com.huivos.morai;

import java.util.concurrent.Callable;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;

// Keep at most one idle model between consecutive dictations. A stream,
// its audio, hotwords and recognition state never enter this cache.
final class SpeechModelCache<T> {
    private final ScheduledExecutorService worker;
    private final Consumer<T> dispose;
    private T idle;
    private String key;
    private ScheduledFuture<?> expiry;
    private long generation;
    private boolean loading, background;
    private int waiting;

    SpeechModelCache(ScheduledExecutorService worker, Consumer<T> dispose) {
        this.worker = worker;
        this.dispose = dispose;
    }

    // Only the decoder waits for an in-flight load. The microphone and
    // lifecycle callbacks never wait for JNI construction.
    synchronized T take(String config) throws InterruptedException {
        while (loading && config.equals(key)) {
            waiting++;
            try { wait(); } finally { waiting--; }
        }
        if (!config.equals(key)) {
            clear();
            return null;
        }
        return detach();
    }

    // Once capture is waiting, hand off the constructed model without
    // running an additional silent inference on the critical path.
    synchronized boolean shouldPrime(String config) {
        return loading && config.equals(key) && !background && waiting==0;
    }

    synchronized void warm(String config, Callable<T> factory) {
        if (background || worker.isShutdown()) return;
        if (config.equals(key)) {
            if (idle != null) scheduleExpiry();
            return;
        }
        clear();
        key = config;
        loading = true;
        long ticket = generation;
        worker.execute(() -> {
            synchronized (this) {
                if (ticket != generation) return;
            }
            T model = null;
            try { model = factory.call(); }
            catch (Exception | LinkageError ignored) { /* Normal startup can retry. */ }
            finally {
                synchronized (this) {
                    if (ticket == generation) {
                        loading = false;
                        idle = model;
                        if (model != null) scheduleExpiry();
                        else key = null;
                        notifyAll();
                        model = null;
                    }
                }
                if (model != null) dispose.accept(model);
            }
        });
    }

    synchronized void keep(String config, T model) {
        clear();
        if (worker.isShutdown()) {
            dispose.accept(model);
            return;
        }
        idle = model;
        key = config;
        scheduleExpiry();
    }

    synchronized void background(boolean value) {
        background = value;
        if (idle != null) scheduleExpiry();
    }

    private void scheduleExpiry() {
        if (expiry != null) expiry.cancel(false);
        long ticket = ++generation;
        expiry = worker.schedule(() -> {
            synchronized (this) {
                if (ticket == generation) clear();
            }
        }, background ? 45 : 300, TimeUnit.SECONDS);
    }

    private T detach() {
        generation++;
        loading = false;
        notifyAll();
        if (expiry != null) expiry.cancel(false);
        expiry = null;
        T model = idle;
        idle = null;
        key = null;
        return model;
    }

    synchronized void clear() {
        T model = detach();
        if (model != null) worker.execute(() -> dispose.accept(model));
    }
}
