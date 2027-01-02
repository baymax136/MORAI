import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCli } from '../providers/cli/run.mjs';
import { cliSpec } from './probes.mjs';

// Called only after an explicit single-client request. Never run as part of local checks.
export async function conversation(id, signal) {
  const dir = await mkdtemp(join(tmpdir(), 'morai-client-check-'));
  try {
    const spec = cliSpec(id);
    const key = randomUUID().slice(0, 8);
    const ask = (text, session) => runCli({ id, spec, session, text, cwd: dir, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(120000)]) : AbortSignal.timeout(120000) });
    const first = await ask('Do not use any tools. Remember the value ' + key + '. Reply with just that value.');
    const second = await ask('Do not use any tools. Return only the value from my last message.', first.session);
    if (first.text.includes(key) && second.text.includes(key) && second.session === first.session) {
      return { status: 'pass', detail: '真实发送、回复与指定会话续聊通过' };
    }
    return { status: 'fail', detail: '续聊上下文或输出内容不匹配' };
  } catch { return { status: 'fail', detail: '真实对话失败，请检查登录、模型权限和接口输出' }; }
  finally { await rm(dir, { recursive: true, force: true, maxRetries: 3 }); }
}
