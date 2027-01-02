import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdtempSync, rmSync, mkdirSync, copyFileSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { setTimeout as pause } from 'node:timers/promises';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { heartbeat, recoveryHistory } from '../lib/guard-health.mjs';
import { createDesktopRecovery } from '../lib/desktop-recovery.mjs';
import { createProcessManager } from '../lib/process-manager.mjs';
import { hostBundle } from '../public/speech-strategy.js';
import { createSpeechBundles } from '../lib/speech-bundles.mjs';

test('隔离启动器和服务退出后守护进程分别拉起，主动停止不拉起', { timeout: 30000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'morai-guard-ipc-'));
  const file = name => join(dir, name);
  const write = (name, content) => writeFileSync(file(name), content);
  for (const name of ['scripts', 'lib']) mkdirSync(file(name));
  for (const name of ['scripts/start-cdp-guard.mjs', 'lib/guard-health.mjs']) {
    copyFileSync(new URL('../' + name, import.meta.url), file(name));
  }
  write('lib/source-update.mjs', 'export const createSourceUpdateDetector = () => () => null;');
  write('lib/listen-addresses.mjs', 'export const portConflictExit = 98;');
  write('scripts/start-cdp.mjs', 'export const prepareCdp = () => ({ args:["web.cjs"], env:process.env });');
  write('web.cjs', `
    const fs = require("node:fs");
    fs.appendFileSync("web", "w");
    if (fs.readFileSync("web", "utf8") === "w") process.exit(1);
    process.on("disconnect", () => process.exit(0));
    process.on("message", msg => { if (msg === "stop") process.exit(0); });
    process.send("alive");
    process.send("relaunch");
  `);
  write('index.js', 'require("node:fs").writeFileSync("recovered", process.env.MORAI_RECOVERIES);');
  write('launcher.cjs', `
    const child = require("node:child_process").spawn(process.execPath, ["scripts/start-cdp-guard.mjs"], {
      env: { ...process.env, MORAI_GUARD:"1", MORAI_WATCH_SOURCE:"1", PORTABLE_EXECUTABLE_FILE:"", MORAI_RECOVERIES:"" },
      windowsHide:true, detached:true, stdio:["ignore","pipe","pipe","ipc"]
    });
    for (const stream of [child.stdout,child.stderr]) stream.on('data',chunk => require("node:fs").appendFileSync("events",chunk));
    child.on("message", msg => process.send(msg));
    child.on("exit", code => process.exit(code));
    process.on("message", msg => { if (msg === "stop") child.send(msg); else process.exit(0); });
    process.on("disconnect", () => child.send("stop"));
    child.send("alive");
  `);
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  for (const control of ['stop', 'crash']) {
    const launcher = spawn(process.execPath, ['launcher.cjs'], { cwd: dir, windowsHide: true,
      stdio: ['ignore','ignore','ignore','ipc'] });
    try {
      const [message] = await once(launcher, 'message', { signal: AbortSignal.timeout(9000) });
      assert.equal(message, 'relaunch');
      const exit = once(launcher, 'exit');
      launcher.send(control);
      await exit;
    } finally { if (launcher.connected) launcher.disconnect(); }
    if (control === 'stop') {
      assert.equal(readFileSync(file('web'), 'utf8'), 'ww');
      assert.ok(!existsSync(file('recovered')));
    }
  }
  for (let i = 0; i < 100 && !existsSync(file('recovered')); i++) await pause(75);
  assert.ok(existsSync(file('recovered')), readFileSync(file('events'), 'utf8'));
  assert.match(readFileSync(file('recovered'), 'utf8'), /^\d+$/);
});

test('守护心跳忽略电脑睡眠，连续丢失才恢复，十分钟最多三次', () => {
  let now = 0;
  const timer = heartbeat({ now: () => now });
  now += 100000;
  assert.equal(timer.expired(), false);
  for (let i = 1; i <= 9; i++) {
    now += 10000;
    assert.equal(timer.expired(), i === 9);
  }
  timer.beat();
  assert.equal(timer.expired(), false);
  assert.equal(recoveryHistory('100,101,102', 103), null);
  assert.equal(recoveryHistory('100,101,102', 600100), '101,102,600100');
});

test('独立网页服务可以核对已有 Codex 进程和窗口，不向网页提供桌面启动权限', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'morai-web-process-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const windows = [{ number: 'test', rendererPid: 202, bindings: [{ tag: 'web', port: 8787 }] }];
  const manager = createProcessManager({
    targets: {}, recovery: { latest() {} }, supervised: false, config: join(dir, 'settings.json'),
    windows: async () => ({ pid: 101, cdpPort: 9223, clients: 1, windows })
  });
  const { apps: [app] } = await manager.view();
  assert.equal(app.id, 'codex');
  assert.equal(app.pid, 101);
  assert.equal(app.cdpPort, 9223);
  assert.equal(app.windowsOnly, true);
  assert.equal(app.restartAll, false);
  assert.deepEqual(app.windows, windows);
  assert.throws(() => manager.watch('codex', true));
});

test('守护只重启明确授权、持续无响应的同一进程，正常退出和短暂卡顿都跳过', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'morai-guard-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let now = 0, pid = 20, hung = true;
  const calls = [];
  const options = {
    config: join(dir, 'settings.json'), now: () => now, supervised: true, platform: 'win32',
    targets: { app: { label: 'App', install: () => ({ desktopPath: 'app.exe' }) } },
    recovery: {
      latest() {},
      async prepare(id, auth, intent, proc) {
        assert.ok(auth());
        calls.push([id, intent, proc.pid]);
        return { token: 'ticket' };
      },
      start(id, body) { assert.deepEqual(body, { token: 'ticket', confirm: true }); }
    },
    probe: async () => ({ app: pid && { pid, started: '1', path: 'SECRET', command: 'SECRET', windows: [{ hung }] } })
  };
  let manager = createProcessManager(options);
  const tick = async () => { await manager.tick(); now += 20000; };
  for (let i = 0; i < 5; i++) await tick();
  assert.throws(() => manager.watch('other', true));
  manager.watch('app', true);
  manager = createProcessManager(options);
  assert.ok(!JSON.stringify(await manager.view()).includes('SECRET'));
  await tick(); await tick();
  hung = false; await tick();
  hung = true; await tick(); await tick();
  pid = 21; await tick(); await tick();
  pid = undefined; await tick();
  assert.deepEqual(calls, []);
  pid = 22; for (let i = 0; i < 9; i++) await tick();
  assert.deepEqual(calls, [['app','hung',22]]);
  manager.watch('app', false);
  now += 500000; await tick();
  assert.equal(calls.length, 1);
});

test('进程操作保留普通模式，原进程变化不能强退，原生应用不能注入 CDP', async () => {
  let proc = { pid: 1, started: '100' };
  const calls = [];
  const app = { install: () => ({ desktopPath: 'app' }), tasks: () => false, label: 'App',
    close(pid, info, hung) { calls.push(['close', pid, hung]); proc = {}; } };
  const recovery = createDesktopRecovery({ app: { ...app, nativeOnly: true } }, {
    probe: async () => proc, async launch(_, env, cdp) { calls.push(['launch', cdp]); proc = { pid: 2 }; }
  });
  const auth = () => true;
  await assert.rejects(recovery.prepare('app', auth, 'cdp'));
  await assert.rejects(recovery.prepare('app', auth, 'hung', { pid: 1, started: '099' }));
  await assert.rejects(recovery.prepare('app', auth, 'start'));
  const { token } = await recovery.prepare('app', auth, 'restart');
  const job = recovery.start('app', { token, confirm: true }, auth);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(job.state, 'connected');
  assert.deepEqual(calls, [['close',1,false], ['launch',false]]);
});

test('电脑组合包校验全部组件后才切换，失败、取消或版本变化均保留旧配置', async () => {
  const plan = hostBundle('medium', { local: { models: [] } });
  assert.deepEqual(plan.parts.map(p => p.id), ['paraformer-zh-en', 'sensevoice']);
  let done, allowed = true, applied = 0;
  const asr = {
    getStatus: () => ({}),
    startInstall(id, options) { done = options; },
    isReady: () => true, isRefinerReady: () => true, ensureRecognizer: async () => {}
  };
  const jobs = createSpeechBundles(asr);
  const submit = () => jobs.start(plan, () => allowed, () => applied++);
  const flush = () => new Promise(resolve => setImmediate(resolve));
  submit();
  assert.throws(submit);
  done.onComplete(); await flush();
  assert.equal(done.refine, 'sensevoice');
  done.onError(Error('下载失败')); await flush();
  assert.match(jobs.status({}).error, /下载失败/);
  submit(); jobs.cancel(); done.onComplete(); await flush();
  assert.match(jobs.status({}).error, /取消/);
  submit(); allowed = false; done.onComplete(); await flush();
  assert.equal(applied, 0);
  allowed = true; submit(); done.onComplete(); await flush(); done.onComplete(); await flush();
  assert.equal(applied, 1);
  assert.equal(jobs.busy, false);
});
