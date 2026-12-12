import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createKimiKapClient, kapSessionPath } from '../lib/providers/kimi/kap-client.mjs';

async function register(home, port, product) {
  const instances = join(home, 'server', 'instances');
  await mkdir(instances, { recursive: true });
  await writeFile(join(instances, `${port}.json`), JSON.stringify({
    host: '127.0.0.1', port, pid: process.pid, product
  }));
}

test('uses each Kimi home token and selects the KAP instance running the shared session', async t => {
  const root = await mkdtemp(join(tmpdir(), 'morai-kap-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const first = join(root, 'first');
  const second = join(root, 'second');
  const desktop = '27100', web = '27101', otherAccount = '27102';
  await register(first, Number(desktop), 'kimi-code-desktop');
  await register(first, Number(web), 'kimi-code-cli');
  await register(second, Number(otherAccount), 'kimi-code-cli');
  await writeFile(join(first, 'server.token'), 'fixture-first');
  await writeFile(join(second, 'server.token'), 'fixture-second');

  const threadPath = kapSessionPath('shared');
  const fetchImpl = async (url, options) => {
    const { port, pathname } = new URL(url);
    const foreign = port === otherAccount;
    assert.equal(options.headers.Authorization, `Bearer fixture-${foreign ? 'second' : 'first'}`);
    if (pathname === '/api/v1/meta') return Response.json({ code: 0, data: {
      kimi_agent_protocol_version: '1.0.0', home_dir: foreign ? second : first
    } });
    if (pathname === threadPath) return Response.json({ code: 0, data: { id: 'shared', activity: 'turn' } });
    if (pathname === `${threadPath}/prompts`) return Response.json({ code: 0, data: {
      active: port === web ? { prompt_id: 'active-first', status: 'running' } : null,
      queued: []
    } });
    if (pathname === `${threadPath}/steer`) {
      assert.equal(port, web);
      return Response.json({ code: 0, data: { prompt_id: JSON.parse(options.body).prompt_id } });
    }
    assert.fail(`Unexpected KAP request: ${pathname}`);
  };
  const firstClient = createKimiKapClient({ home: first, cliSpec: null, fetchImpl });
  const secondClient = createKimiKapClient({ home: second, cliSpec: null, fetchImpl });
  t.after(() => Promise.all([firstClient.close(), secondClient.close()]));
  const owner = await firstClient.findSession('shared');
  assert.equal(owner.prompts.active.prompt_id, 'active-first');
  assert.deepEqual(await owner.server.request(`${threadPath}/steer`, { prompt_id: 'steered' }), { prompt_id: 'steered' });
  assert.equal((await secondClient.findSession('shared')).prompts.active, null);
});
