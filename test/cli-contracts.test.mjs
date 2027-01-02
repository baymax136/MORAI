import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { cliEngines } from '../lib/engine-selection.mjs';
import { cliRequest, cliResponse } from '../lib/providers/cli/protocol.mjs';
import { createCliProvider } from '../lib/providers/cli/index.mjs';

import { native, fixtures } from '../lib/software/cli-samples.mjs';
const resumeFlags = ['resume', '--conversation', '--resume', '--session-id', '--session'];
for (const [i, { id, label }] of cliEngines.entries()) {
  test(label + ' · 结构化回复、失败判定与精确续聊', () => {
    const text = '--dangerously-skip-permissions\n&echo %X% 中文';
    const first = cliRequest(id, text);
    const resumed = cliRequest(id, text, native);
    assert.ok(!first.args.includes(resumeFlags[i]));
    assert.ok(resumed.args.includes(resumeFlags[i]) && resumed.args.includes(native));
    assert.ok(!resumed.args.join(' ').includes('dangerously'));
    assert.equal(id === 'antigravity-cli' ? JSON.parse(first.input).message.content : first.input, text);
    assert.throws(() => cliRequest(id, text, '--last'));
    const parser = cliResponse(id);
    parser.accept({ type: 'future', text: 'private' });
    for (const line of fixtures[id].slice(0, -1)) parser.accept(line);
    assert.throws(() => parser.result(0));
    parser.accept(fixtures[id].at(-1));
    assert.equal(parser.result(0).text, '收到');
    assert.equal(parser.state.session, native);
    assert.throws(() => parser.result(1));
    assert.throws(() => cliResponse(id, 'different').accept(fixtures[id][0]), /不匹配/);
    const unconfirmed = cliResponse(id, native);
    for (const line of fixtures[id]) unconfirmed.accept(JSON.parse(JSON.stringify(line), (key, value) =>
      value === native ? undefined : value));
    assert.throws(() => unconfirmed.result(0), /会话编号/);
    parser.accept({ type: 'error', message: 'secret' });
    assert.throws(() => parser.result(0), /失败/);
    assert.doesNotMatch(JSON.stringify(parser.state), /private|secret/);
  });
}

test('失败的终止事件不能因为退出码为零而被视为成功', () => {
  for (const [id, event] of [
    ['codex-cli', { type: 'turn.failed' }],
    ['deepseek-harness', { type: 'final', reason: { kind: 'aborted' }, text: 'bad' }],
    ['claude-code', { type: 'result', subtype: 'error', is_error: true, result: 'bad' }],
    ['antigravity-cli', { event: 'result', result: { status: 'FAILED', response: 'bad' } }]
  ]) {
    const parser = cliResponse(id, native);
    parser.accept(event);
    assert.throws(() => parser.result(0), /失败/);
  }
});

async function waitFor(fn) {
  for (let i = 0; i < 200; i++) {
    if (fn()) return;
    await delay(40);
  }
  assert.fail('等待 CLI 状态超时');
}

test('五个 CLI 通过真实子进程收发多行文本，持久化、跨重启续聊、停止任务和隔离历史', async t => {
  const root = await mkdtemp(join(tmpdir(), 'morai-cli-test-'));
  const script = join(root, '测试 client.mjs');
  const open = new Set();
  t.after(async () => {
    for (const item of open) await item.close();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  await writeFile(script, [
    'const fixtures = ' + JSON.stringify(fixtures),
    'const [id,...args] = process.argv.slice(2); let raw="";',
    'if(args.includes("--help")) {console.log("--standalone");process.exit(0)}',
    'for await (const b of process.stdin) raw+=b;',
    'const text=id==="antigravity-cli"?JSON.parse(raw).message.content:raw;',
    'if(text==="wait") await new Promise(resolve=>setTimeout(resolve,60000));',
    'if(text==="second"!==args.includes("session-12345678") || args.includes(text)) process.exit(2);',
    'if(process.env.MORAI_DATA_DIR) process.exit(3);',
    'process.stderr.write("diagnostic token=private");',
    'const out=Buffer.from("banner\\r\\n"+fixtures[id].map(x=>JSON.stringify(x)).join("\\r\\n"));',
    'for(let i=0;i<out.length;i+=5)process.stdout.write(out.subarray(i,i+5));'
  ].join('\n'));
  const provider = entry => {
    const created = createCliProvider(entry, { moraiData: root,
      resolve: () => ({ command: process.execPath, argsPrefix: [script, entry.id] }) });
    open.add(created);
    return created;
  };
  for (const entry of cliEngines) {
    const p = provider(entry);
    const { workspaceId } = await p.createWorkspace({ name: 'project', path: root });
    const { threadId } = await p.createThread({ workspaceId });
    const snapshots = [];
    const sink = Object.assign(new EventEmitter(), { writeHead() {}, write(frame) {
      if (frame.startsWith('event: state')) snapshots.push(JSON.parse(frame.split('data: ')[1]));
    }, end() { this.emit('close'); } });
    p.stream(threadId, sink);
    await p.send(threadId, { text: '中文\n&whoami', requestId: 'request' });
    await assert.rejects(p.send(threadId, { text: 'duplicate' }), /正在执行/);
    await waitFor(() => !p.restartBlocker());
    assert.equal(snapshots.at(-1).items.at(-1).text, '收到', JSON.stringify(snapshots.at(-1)));
    assert.equal(snapshots.at(-1).turns[0].status, 'completed');
    assert.ok(snapshots.some(s => s.active));
    assert.doesNotMatch(JSON.stringify(snapshots), /private|session-12345678/);
    assert.equal((await p.setPin(threadId, true)).threads[0].pinned, true);
    await p.close();
    open.delete(p);
    const q = provider(entry);
    assert.equal(q.listThreads().threads.length, 1);
    await q.send(threadId, { text: 'second' });
    await waitFor(() => !q.restartBlocker());
    assert.equal(q.readHistoryPage(threadId).turns.at(-1).status, 'completed');
    await assert.rejects(q.send(threadId, { text: 'text', attachments: ['file'] }), /文本/);
    const { threadId: other } = await q.createThread({ workspaceId });
    const { turnId } = await q.send(other, { text: 'wait' });
    await assert.rejects(q.interrupt(other, { turnId: 'old' }));
    await q.interrupt(other, { turnId });
    assert.equal(q.readHistoryPage(other).turns[0].status, 'interrupted');
    assert.equal(q.readHistoryPage(threadId).turns.length, 2);
  }
});
