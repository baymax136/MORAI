import { Worker, parentPort, workerData } from 'node:worker_threads';
import { createKimiIndexStore } from './index-store.mjs';

// A shared workspace can have several accounts. Its periodic status scans
// must not block streaming audio, the relay heartbeat or other clients.
const role = 'morai-kimi-index';
if (parentPort && workerData === role) {
  parentPort.on('message', ({ id, home, pins, sharedHome }) => {
    try {
      const result = createKimiIndexStore(home, pins, { sharedHome }).list();
      parentPort.postMessage({ id, result });
    } catch {
      parentPort.postMessage({ id, error: true });
    }
  });
}

let worker;
let serial = 0;
const pending = new Map();
function scanner() {
  if (worker) return worker;
  const instance = new Worker(new URL(import.meta.url), { workerData: role, execArgv: [] });
  worker = instance;
  function fail() {
    if (worker !== instance) return;
    worker = undefined;
    for (const job of pending.values()) {
      clearTimeout(job.timer);
      job.reject(new Error('Kimi 会话列表读取中断，请稍后刷新。'));
    }
    pending.clear();
    void instance.terminate();
  }
  instance.once('error', fail);
  instance.once('exit', fail);
  instance.on('message', ({ id, error, result }) => {
    if (worker !== instance) return;
    const job = pending.get(id);
    if (!job) return;
    clearTimeout(job.timer);
    pending.delete(id);
    if (!pending.size) instance.unref();
    if (error) job.reject(new Error('Kimi 会话列表读取失败。'));
    else job.resolve(result);
  });
  return instance;
}

export function createKimiScanner(home, pins, sharedHome) {
  let overview;
  function read() {
    return new Promise((resolve, reject) => {
      const instance = scanner();
      const id = ++serial;
      const timer = setTimeout(() => {
        if (worker === instance && pending.has(id)) void instance.terminate();
      }, 30_000);
      pending.set(id, { resolve, reject, timer });
      instance.ref();
      try {
        instance.postMessage({ id, home, pins, sharedHome });
      } catch (err) {
        clearTimeout(timer);
        pending.delete(id);
        if (!pending.size) instance.unref();
        reject(err);
      }
    });
  }
  return async function list(forOverview = false) {
    // Only deduplicate overlapping background reads. An explicit refresh
    // after editing, pinning or deleting a session always gets a fresh scan.
    if (!forOverview) return read();
    overview ??= read().finally(() => { overview = undefined; });
    return structuredClone(await overview);
  };
}
