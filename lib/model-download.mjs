import { execFileSync } from 'node:child_process';
import { createWriteStream, statSync } from 'node:fs';
import { rename, rm } from 'node:fs/promises';
import { isIPv6 } from 'node:net';
import { basename } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { EnvHttpProxyAgent, fetch } from 'undici';
import { localizeError } from '../public/error-text.js';

function macHttpsProxy() {
  try {
    return execFileSync('/usr/sbin/scutil', ['--proxy'], { encoding: 'utf8', timeout: 2000 });
  } catch {
    return '';
  }
}

export function createModelFetch({ platform = process.platform, env = process.env, readMacProxy = macHttpsProxy } = {}) {
  let proxyKey;
  let dispatcher;
  return (url, options) => {
    const httpProxy = env.http_proxy ?? env.HTTP_PROXY;
    let httpsProxy = env.https_proxy ?? env.HTTPS_PROXY;
    if (!httpProxy && !httpsProxy && platform === 'darwin') {
      const settings = readMacProxy();
      const host = settings.match(/^\s*HTTPSProxy\s*:\s*(\S+)\s*$/m)?.[1];
      const port = Number(settings.match(/^\s*HTTPSPort\s*:\s*(\d+)\s*$/m)?.[1]);
      if (/^\s*HTTPSEnable\s*:\s*1\s*$/m.test(settings) && port > 0 && port <= 65535) {
        if (host && /^[\w.-]+$/.test(host)) httpsProxy = `http://${host}:${port}`;
        else if (host && isIPv6(host)) httpsProxy = `http://[${host}]:${port}`;
      }
    }
    const noProxy = env.no_proxy ?? env.NO_PROXY;
    const nextKey = JSON.stringify([httpProxy, httpsProxy, noProxy]);
    if (proxyKey !== nextKey) {
      const next = httpProxy || httpsProxy ? new EnvHttpProxyAgent({ httpProxy, httpsProxy, noProxy }) : undefined;
      void dispatcher?.close().catch(() => {});
      dispatcher = next;
      proxyKey = nextKey;
    }
    return fetch(url, { ...options, dispatcher });
  };
}

const fetchModel = createModelFetch();

export async function downloadModelFile(sources, minBytes, destPath, signal, onProgress, fetchImpl = fetchModel) {
  let lastFailure;
  const tempPath = destPath + '.part';
  for (const { url, label } of sources) {
    const stalled = new AbortController();
    const attempt = AbortSignal.any([signal, stalled.signal]);
    let timer;
    try {
      onProgress({ mirror: label, received: 0, total: 0 });
      timer = setTimeout(() => stalled.abort(), 45_000);
      timer.unref();
      const response = await fetchImpl(url, { redirect: 'follow', signal: attempt });
      if (response.status !== 200 || !response.body) {
        await response.body?.cancel();
        throw new Error(`下载响应异常（HTTP ${response.status}）`);
      }
      const total = Number(response.headers.get('content-length')) || 0;
      let received = 0;
      const readable = Readable.fromWeb(response.body);
      timer.refresh();
      readable.on('data', chunk => {
        timer.refresh();
        received += chunk.length;
        onProgress({ mirror: label, received, total });
      });
      await pipeline(readable, createWriteStream(tempPath), { signal: attempt });
      const bytes = statSync(tempPath).size;
      if (bytes < minBytes) throw new Error(`文件大小异常（${bytes} 字节）`);
      await rename(tempPath, destPath);
      return;
    } catch (error) {
      await rm(tempPath, { force: true }).catch(() => {});
      if (signal.aborted) throw new Error('已取消模型下载。');
      const reason = stalled.signal.aborted ? '下载长时间未收到数据。' : localizeError(error, '网络异常，请稍后重试。');
      lastFailure = new Error(`${label} 下载 ${basename(destPath)} 失败：${reason}`);
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastFailure ?? new Error('没有可用的模型下载地址。');
}
