import { setTimeout as delay } from 'node:timers/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sendControl } from '../desktop/control.mjs';

export async function runCommand(args, send = sendControl, wait = delay) {
  const result = await send(args);
  if (!result.pending) return result;
  // Do not repeat a mutating request if the old desktop disconnects. Only
  // the new instance can confirm that this particular snapshot was accepted.
  const deadline = Date.now() + 120000;
  while (Date.now() < deadline) {
    await wait(1000);
    const current = await send(['status']).catch(() => null);
    if (!current || current.pid === result.pid) continue;
    if (current.failedBatch === result.pending) throw Error('本机更新启动失败，已回退到旧版。');
    if (current.ready && current.activeBatch === result.pending) return current;
  }
  throw Error('等待本机更新启动超时，请用 status 核对结果。批次 ' + result.pending);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    console.log(JSON.stringify(await runCommand(process.argv.slice(2)), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
