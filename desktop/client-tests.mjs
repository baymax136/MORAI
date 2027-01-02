import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createCliProvider } from '../lib/providers/cli/index.mjs';
import { cliRequest, cliResponse } from '../lib/providers/cli/protocol.mjs';
import { fixtures, native } from '../lib/software/cli-samples.mjs';
import { withLocalModel } from '../lib/software/local-model.mjs';
import { createKimiKapClient } from '../lib/providers/kimi/kap-client.mjs';
import { createKimiProvider } from '../lib/providers/kimi/index.mjs';
import { attachmentStore } from '../lib/attachments.mjs';

const verify = condition => { if (!condition) throw Error('检查未通过'); };
async function until(condition, signal) {
  const end = Date.now() + 10000;
  while (!await condition()) {
    if (Date.now() > end) throw Error('等待超时');
    await delay(50, undefined, { signal });
  }
}

// Use MORAI's real provider, database and event decoder in a disposable workspace.
// Only the external model response is replayed. Never access the user's index.
export async function checkAdapter(entry, signal, step) {
  const root = await mkdtemp(join(tmpdir(), 'morai-adapter-'));
  const open = () => createCliProvider(entry, {
    moraiData: root, resolve: () => ({}),
    async run({ id, session, text, onChange, signal: turn }) {
      if (text === 'hold') return new Promise((_, reject) =>
        turn.addEventListener('abort', () => reject(turn.reason), { once: true }));
      const request = cliRequest(id, text, session);
      verify((text === 'second') === request.args.includes(native));
      const parser = cliResponse(id, session);
      for (const event of fixtures[id]) {
        parser.accept(event);
        onChange(parser.state);
      }
      return parser.result(0);
    }
  });
  let provider;
  try {
    step('workspace', 'running');
    provider = open();
    const { workspaceId } = await provider.createWorkspace({ name: 'MORAI', path: root });
    const { threadId } = await provider.createThread({ workspaceId });
    verify(provider.findThread(threadId).workspaceId === workspaceId);
    step('workspace', 'pass');
    step('replay', 'running');
    const send = async text => {
      await provider.send(threadId, { text });
      await until(() => !provider.restartBlocker(), signal);
      const page = provider.readHistoryPage(threadId);
      verify(page.turns.at(-1)?.status === 'completed' && page.items.at(-1)?.text === '收到');
    };
    await send('first');
    step('replay', 'pass');
    step('rename', 'running');
    await provider.renameThread(threadId, '自检会话');
    verify(provider.findThread(threadId).title === '自检会话');
    step('rename', 'pass');
    step('pin', 'running');
    await provider.setPin(threadId, true);
    verify(provider.listThreads().threads[0].pinned);
    await provider.setPin(threadId, false);
    verify(!provider.findThread(threadId).pinned);
    step('pin', 'pass');
    step('history', 'running');
    await provider.close();
    provider = null;
    provider = open();
    await send('second');
    verify(provider.readHistoryPage(threadId).turns.length === 2);
    step('history', 'pass');
    step('interrupt', 'running');
    const { turnId } = await provider.send(threadId, { text: 'hold' });
    await provider.interrupt(threadId, { turnId });
    verify(provider.readHistoryPage(threadId).turns.at(-1)?.status === 'interrupted');
    step('interrupt', 'pass');
  } finally {
    await provider?.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
}

// Start a separate KAP server, with a temporary config and only a synthetic
// provider. No connection to the desktop application's real account or history.
export async function checkKimi(spec, signal, step) {
  await withLocalModel('kimi-cli', signal, async ({ root, cwd, env, seen, origin }) => {
    await writeFile(join(root, 'config.toml'), [
      'default_model = "fixture/mock"', 'auto_session_title = false', '[providers.fixture]', 'type = "openai"',
      'base_url = "' + origin + '/v1"', 'api_key = "fixture"', '[models."fixture/mock"]',
      'provider = "fixture"', 'model = "mock"', 'max_context_size = 128000', 'capabilities = ["image_in", "tool_use"]'
    ].join('\n'));
    let child, provider;
    const kap = createKimiKapClient({ home: root, cliSpec: spec, spawnProcess(command, args) {
      signal.throwIfAborted();
      child = spawn(command, args, { cwd, env: { ...env, ...spec.envExtra }, windowsHide: true, stdio: 'ignore' });
      return child;
    } });
    const cancel = () => { if (child && child.exitCode === null) child.kill(); };
    signal.addEventListener('abort', cancel, { once: true });
    try {
      step('kap', 'running');
      const [server] = await kap.servers({ start: true });
      verify(server && !server.issue);
      step('kap', 'pass');
      const uploads = attachmentStore(join(root, 'uploads'));
      provider = createKimiProvider({ id: 'kimi-test', home: root, kapClient: kap, acpClient: { close() {} }, uploads });
      step('workspace', 'running');
      const { threadId } = await provider.createThread({ cwd }, { poolSettings: { model: 'fixture/mock' } });
      verify(threadId);
      step('workspace', 'pass');
      step('rename', 'running');
      await provider.renameThread(threadId, 'MORAI');
      verify((await server.request('/api/v1/sessions/' + threadId)).title === 'MORAI');
      step('rename', 'pass');
      step('model', 'running');
      verify((await provider.getSettings(threadId, false)).current.model === 'fixture/mock');
      step('model', 'pass');
      for (const [key, text, reply] of [['first', 'MORAI_FIRST_PROMPT', 'FIRST_OK'], ['resume', 'MORAI_SECOND_PROMPT', 'SECOND_OK']]) {
        step(key, 'running');
        await provider.send(threadId, { text, requestId: text, delivery: 'immediate' });
        await until(async () => {
          const page = await provider.readHistoryPage(threadId);
          return page.items.some(item => item.kind === 'agentMessage' && item.text?.includes(reply));
        }, signal);
        verify(key === 'first' ? seen.first : seen.second);
        step(key, 'pass');
      }
      verify(seen.context);
      step('context', 'pass');
    } finally {
      signal.removeEventListener('abort', cancel);
      try { await (provider ? provider.close() : kap.close()); }
      finally {
        if (child?.pid && child.exitCode === null && child.signalCode === null) {
          const exit = once(child, 'exit', { signal: AbortSignal.timeout(3000) }).catch(() => {});
          cancel();
          await exit;
        }
      }
    }
  });
}
