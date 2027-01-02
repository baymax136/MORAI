import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { clientVersions, packagedVersion } from '../lib/client-versions.mjs';
import { createKimiKapClient } from '../lib/providers/kimi/kap-client.mjs';
import { createKimiProvider } from '../lib/providers/kimi/index.mjs';
import { engineCatalog } from '../lib/engine-selection.mjs';

test('版本面板只探测允许的客户端，按来源区分安装版、运行版和每个账号的服务', async () => {
  const providers = [{ client: 'kimi', accountLabel: '办公', async versionInfo() {
    return { installed: '2.11.1', runtimes: [
      { source: 'cli', version: '2.8.1', token: 'private', home: '/private' },
      { source: 'desktop', version: '2.10.1' },
      { source: 'acp', version: 'invalid/private' }
    ] };
  } }, { client: 'kimi', accountLabel: '其他', async versionInfo() { throw Error('private'); } }];
  const engines = engineCatalog.map(entry => entry.id);
  const data = await clientVersions({ engines, providers, readDesktops: async ids => {
    assert.deepEqual(ids, engines);
    return { codex: { installed: '26.1218.6710.0', active: '26.1218.5643.0', running: true } };
  } });
  assert.deepEqual(data.clients.map(c => c.id), engines);
  const [office, other] = data.clients.find(c => c.id === 'kimi').accounts;
  assert.match(office.runtimes[0].notice, /2\.8\.1.*2\.11\.1/);
  assert.equal(office.runtimes[1].notice, undefined);
  assert.equal(office.runtimes[2].version, '');
  assert.equal(other.unavailable, true);
  assert.doesNotMatch(JSON.stringify(data), /private|token/);
  const restricted = await clientVersions({ engines: ['doubao'], providers: [
    { client: 'kimi', versionInfo() { assert.fail('不应探测未允许的 Kimi'); } }
  ], readDesktops: async ids => { assert.deepEqual(ids, ['doubao']); return {}; } });
  assert.deepEqual(restricted.clients.map(c => c.id), ['doubao']);
  assert.equal(packagedVersion('codex', 'C:\\WindowsApps\\OpenAI.Codex_26.1218.6710.0_x64__abc\\app\\ChatGPT.exe'), '26.1218.6710.0');
  assert.equal(packagedVersion('workbuddy', 'D:\\WorkBuddy\\versions\\5.13.2\\WorkBuddy-app.exe'), '5.13.2');
});

test('升级 CLI 后不必重启 MORAI 即可读到新版本，检测不会启动服务，退出的进程不再显示', async t => {
  const home = await mkdtemp(join(tmpdir(), 'morai-version-check-'));
  const entry = join(home, 'dist', 'main.mjs');
  const instance = join(home, 'server', 'instances', 'running.json');
  await mkdir(join(home, 'dist'));
  await mkdir(join(home, 'server', 'instances'), { recursive: true });
  const install = version => writeFile(join(home, 'package.json'), JSON.stringify({ name: '@moonshot-ai/kimi-code', version }));
  await writeFile(entry, '');
  await install('2.8.1');
  await writeFile(join(home, 'server.token'), 'fixture');
  await writeFile(instance, JSON.stringify({ host: '127.0.0.1', pid: process.pid, port: 27205, product: 'kimi-code-cli' }));
  const paths = [];
  const kap = createKimiKapClient({ home, cliSpec: { command: process.execPath, argsPrefix: [entry] },
    spawnProcess() { assert.fail('不应该启动服务'); },
    fetchImpl: async url => {
      paths.push(new URL(url).pathname);
      return Response.json({ code: 0, data: { server_version: '2.8.1', kimi_agent_protocol_version: '1', home_dir: home } });
    } });
  const provider = createKimiProvider({ home, kapClient: kap, acpClient: { close() {} } });
  t.after(async () => { await provider.close(); await rm(home, { recursive: true, force: true }); });
  assert.equal((await provider.versionInfo()).installed, '2.8.1');
  await install('2.11.1');
  const info = await provider.versionInfo();
  assert.equal(info.installed, '2.11.1');
  assert.equal(info.runtimes[0].version, '2.8.1');
  assert.match(provider.phoneCapabilities().operations[0][1], /CLI · KAP 2\.8\.1.*已安装 CLI 2\.11\.1/);
  await rm(instance);
  assert.deepEqual((await provider.versionInfo()).runtimes, []);
  assert.equal(kap.compatibility().version, '');
  assert.deepEqual(paths, ['/api/v1/meta']);
});
